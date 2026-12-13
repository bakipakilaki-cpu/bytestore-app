package rs.popovicbranko.bytestore

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.security.MessageDigest

@InvokeArg
class PackagesArgs {
  var packages: Array<String> = arrayOf()
}

@InvokeArg
class InstallArgs {
  lateinit var path: String
  var `package`: String = ""
  var signers: Array<String> = arrayOf()
}

@InvokeArg
class PackageArgs {
  lateinit var `package`: String
}

@InvokeArg
class ShareArgs {
  var title: String = ""
  var text: String = ""
  var url: String = ""
}

@InvokeArg
class KeepAliveArgs {
  var on: Boolean = false
  var title: String = ""
}

/** Android side of Bytestore: installs APKs with PackageInstaller (signer pinned), finds installed
 *  apps, starts them, shares links, reports the network and keeps downloads alive. */
@TauriPlugin
class BytestorePlugin(private val activity: Activity) : Plugin(activity) {
  private val ctx: Context get() = activity.applicationContext
  private val pending = HashMap<Int, Invoke>()
  private val main = Handler(Looper.getMainLooper())
  private val statusAction get() = "${ctx.packageName}.INSTALL_STATUS"
  private var registered = false

  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
      val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
      when (status) {
        PackageInstaller.STATUS_PENDING_USER_ACTION -> {
          val confirm: Intent? = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
          else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
          if (confirm == null) {
            finish(id, null, "Android did not ask to confirm the install.")
            return
          }
          confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          try {
            activity.startActivity(confirm)
          } catch (e: Exception) {
            finish(id, null, "Could not show the install screen.")
          }
        }
        PackageInstaller.STATUS_SUCCESS -> {
          val pkg = intent.getStringExtra(PackageInstaller.EXTRA_PACKAGE_NAME)
          val ret = JSObject()
          pkg?.let { packageInfo(it) }?.let {
            ret.put("versionName", it.versionName ?: "")
            ret.put("versionCode", versionCode(it))
          }
          finish(id, ret, null)
        }
        PackageInstaller.STATUS_FAILURE_ABORTED -> finish(id, null, "Install cancelled.")
        PackageInstaller.STATUS_FAILURE_STORAGE -> finish(id, null, "Not enough space on this device.")
        PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> finish(id, null, "This app does not work on this device.")
        PackageInstaller.STATUS_FAILURE_CONFLICT -> finish(id, null, "Another copy of this app, signed by someone else, is installed.")
        PackageInstaller.STATUS_FAILURE_BLOCKED -> finish(id, null, "Android blocked this install.")
        else -> finish(id, null, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Install failed.")
      }
    }
  }

  private fun finish(id: Int, ok: JSObject?, error: String?) {
    val inv = synchronized(pending) { pending.remove(id) } ?: return
    if (ok != null) inv.resolve(ok) else inv.reject(error ?: "Install failed.")
  }

  private fun ensureReceiver() {
    if (registered) return
    ContextCompat.registerReceiver(ctx, receiver, IntentFilter(statusAction), ContextCompat.RECEIVER_NOT_EXPORTED)
    registered = true
  }

  // When the user leaves the confirm screen without choosing, Android sends nothing: notice it here.
  override fun onResume() {
    super.onResume()
    val ids = synchronized(pending) { pending.keys.toList() }
    if (ids.isEmpty()) return
    main.postDelayed({ checkStuck(ids, 0) }, 4000)
  }

  private fun checkStuck(ids: List<Int>, round: Int) {
    val installer = ctx.packageManager.packageInstaller
    for (id in ids) {
      if (synchronized(pending) { !pending.containsKey(id) }) continue
      val info = installer.getSessionInfo(id)
      when {
        info == null -> finish(id, null, "Install cancelled.")
        info.isActive && round < 20 -> main.postDelayed({ checkStuck(listOf(id), round + 1) }, 3000)
        !info.isActive -> {
          try { installer.abandonSession(id) } catch (_: Exception) {}
          finish(id, null, "Install cancelled.")
        }
      }
    }
  }

  private fun packageInfo(pkg: String, flags: Int = 0): PackageInfo? = try {
    if (Build.VERSION.SDK_INT >= 33) ctx.packageManager.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(flags.toLong()))
    else @Suppress("DEPRECATION") ctx.packageManager.getPackageInfo(pkg, flags)
  } catch (_: PackageManager.NameNotFoundException) {
    null
  }

  private fun installerOf(pkg: String): String? = try {
    if (Build.VERSION.SDK_INT >= 30) ctx.packageManager.getInstallSourceInfo(pkg).installingPackageName
    else @Suppress("DEPRECATION") ctx.packageManager.getInstallerPackageName(pkg)
  } catch (_: Exception) {
    null
  }

  @Suppress("DEPRECATION")
  private fun certs(info: PackageInfo?): Set<String> {
    if (info == null) return emptySet()
    val sigs = if (Build.VERSION.SDK_INT >= 28) {
      val s = info.signingInfo ?: return emptySet()
      if (s.hasMultipleSigners()) s.apkContentsSigners else s.signingCertificateHistory
    } else info.signatures
    return sigs?.map { sha256(it.toByteArray()) }?.toSet() ?: emptySet()
  }

  private fun sha256(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02X".format(it) }

  private fun norm(fp: String) = fp.replace(":", "").replace(" ", "").uppercase()

  private fun versionCode(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()

  @Command
  fun deviceInfo(invoke: Invoke) {
    val ret = JSObject()
    ret.put("sdk", Build.VERSION.SDK_INT)
    ret.put("abis", JSArray().apply { Build.SUPPORTED_ABIS.forEach { put(it) } })
    invoke.resolve(ret)
  }

  @Command
  fun packages(invoke: Invoke) {
    val args = invoke.parseArgs(PackagesArgs::class.java)
    val out = JSObject()
    for (pkg in args.packages) {
      val info = packageInfo(pkg) ?: continue
      val o = JSObject()
      o.put("versionName", info.versionName ?: "")
      o.put("versionCode", versionCode(info))
      installerOf(pkg)?.let { o.put("installer", it) }
      out.put(pkg, o)
    }
    val ret = JSObject()
    ret.put("packages", out)
    invoke.resolve(ret)
  }

  @Command
  fun network(invoke: Invoke) {
    val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val caps = cm.getNetworkCapabilities(cm.activeNetwork)
    val ret = JSObject()
    ret.put("connected", caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true)
    ret.put("metered", caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) != true)
    invoke.resolve(ret)
  }

  @Command
  fun installApk(invoke: Invoke) {
    val args = invoke.parseArgs(InstallArgs::class.java)
    val file = File(args.path)
    if (!file.isFile) return invoke.reject("The downloaded file is missing.")
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
    val archive = if (Build.VERSION.SDK_INT >= 33) ctx.packageManager.getPackageArchiveInfo(file.path, PackageManager.PackageInfoFlags.of(flags.toLong()))
    else @Suppress("DEPRECATION") ctx.packageManager.getPackageArchiveInfo(file.path, flags)
    if (archive == null) return invoke.reject("This file is not a working Android app.")
    if (args.`package`.isNotEmpty() && archive.packageName != args.`package`)
      return invoke.reject("The file is a different app than the store says.")
    val newCerts = certs(archive)
    val pinned = args.signers.map { norm(it) }.filter { it.isNotEmpty() }.toSet()
    if (pinned.isNotEmpty() && newCerts.intersect(pinned).isEmpty())
      return invoke.reject("The app is not signed by its developer. It was not installed.")
    val installed = packageInfo(archive.packageName, flags)
    if (installed != null) {
      val have = certs(installed)
      if (have.isNotEmpty() && have.intersect(newCerts).isEmpty())
        return invoke.reject("The installed copy is signed by someone else. Remove it first.")
    }

    try {
      ensureReceiver()
      val installer = ctx.packageManager.packageInstaller
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
      params.setAppPackageName(archive.packageName)
      params.setSize(file.length())
      params.setInstallReason(PackageManager.INSTALL_REASON_USER)
      if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
      if (Build.VERSION.SDK_INT >= 34) params.setRequestUpdateOwnership(true)
      val id = installer.createSession(params)
      installer.openSession(id).use { session ->
        session.openWrite("base.apk", 0, file.length()).use { out ->
          file.inputStream().use { it.copyTo(out, 1 shl 16) }
          session.fsync(out)
        }
        val intent = Intent(statusAction).setPackage(ctx.packageName)
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        val pi = PendingIntent.getBroadcast(ctx, id, intent, piFlags)
        synchronized(pending) { pending[id] = invoke }
        session.commit(pi.intentSender)
      }
    } catch (e: Exception) {
      invoke.reject("Install failed: ${e.message}")
    }
  }

  @Command
  fun uninstall(invoke: Invoke) {
    val args = invoke.parseArgs(PackageArgs::class.java)
    try {
      val i = Intent(Intent.ACTION_DELETE, Uri.parse("package:${args.`package`}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(i)
      invoke.resolve(JSObject())
    } catch (e: Exception) {
      invoke.reject("Could not open the remove screen.")
    }
  }

  @Command
  fun launch(invoke: Invoke) {
    val args = invoke.parseArgs(PackageArgs::class.java)
    val i = ctx.packageManager.getLaunchIntentForPackage(args.`package`)
      ?: return invoke.reject("This app has no start screen.")
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    activity.startActivity(i)
    invoke.resolve(JSObject())
  }

  @Command
  fun share(invoke: Invoke) {
    val args = invoke.parseArgs(ShareArgs::class.java)
    val send = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_SUBJECT, args.title)
      putExtra(Intent.EXTRA_TEXT, if (args.text.isNotEmpty() && args.text != args.title) "${args.text}\n${args.url}" else "${args.title}\n${args.url}")
    }
    activity.startActivity(Intent.createChooser(send, args.title))
    invoke.resolve(JSObject())
  }

  @Command
  fun colors(invoke: Invoke) {
    val ret = JSObject()
    if (Build.VERSION.SDK_INT >= 31) {
      val c = ctx.getColor(android.R.color.system_accent1_500)
      ret.put("accent", String.format("#%06X", 0xFFFFFF and c))
    }
    invoke.resolve(ret)
  }

  /** Space taken by the status bar, the navigation / gesture bar and a camera cutout, in CSS pixels. */
  @Command
  fun insets(invoke: Invoke) {
    main.post {
      val ret = JSObject()
      val view = activity.window.decorView
      val ins = ViewCompat.getRootWindowInsets(view)
        ?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val d = view.resources.displayMetrics.density
      ret.put("top", (ins?.top ?: 0) / d)
      ret.put("bottom", (ins?.bottom ?: 0) / d)
      ret.put("left", (ins?.left ?: 0) / d)
      ret.put("right", (ins?.right ?: 0) / d)
      invoke.resolve(ret)
    }
  }

  @Command
  fun canInstall(invoke: Invoke) {
    val ret = JSObject()
    ret.put("allowed", ctx.packageManager.canRequestPackageInstalls())
    invoke.resolve(ret)
  }

  @Command
  fun openInstallSettings(invoke: Invoke) {
    val i = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
    activity.startActivity(i)
    invoke.resolve(JSObject())
  }

  @Command
  fun keepAlive(invoke: Invoke) {
    val args = invoke.parseArgs(KeepAliveArgs::class.java)
    try {
      if (args.on) {
        val i = Intent(ctx, KeepAliveService::class.java).putExtra("title", args.title)
        ContextCompat.startForegroundService(ctx, i)
      } else {
        ctx.stopService(Intent(ctx, KeepAliveService::class.java))
      }
      invoke.resolve(JSObject())
    } catch (e: Exception) {
      // Android may refuse a foreground service while Bytestore is in the background.
      invoke.reject("Could not keep the download running in the background.")
    }
  }
}
