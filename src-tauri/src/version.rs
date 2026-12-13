//! Version strings from the catalog: dotted numbers ("1.4.0", "1.8") with an optional
//! pre-release suffix after "-" ("1.5.0-beta.2"), which sorts before the plain number.

use std::cmp::Ordering;

fn split(v: &str) -> (&str, Option<&str>) {
    let v = v.trim();
    let v = v.strip_prefix('v').or_else(|| v.strip_prefix('V')).unwrap_or(v);
    let v = v.split('+').next().unwrap_or(v); // build metadata never counts
    match v.split_once('-') {
        Some((main, pre)) => (main, Some(pre)),
        None => (v, None),
    }
}

fn cmp_ident(a: &str, b: &str) -> Ordering {
    match (a.parse::<u64>(), b.parse::<u64>()) {
        (Ok(x), Ok(y)) => x.cmp(&y),
        (Ok(_), Err(_)) => Ordering::Less, // numbers sort before words (semver rule)
        (Err(_), Ok(_)) => Ordering::Greater,
        _ => a.cmp(b),
    }
}

/// Compares two versions. Missing parts count as 0, so "1.8" == "1.8.0".
pub fn compare(a: &str, b: &str) -> Ordering {
    let (am, ap) = split(a);
    let (bm, bp) = split(b);
    let an: Vec<&str> = am.split('.').collect();
    let bn: Vec<&str> = bm.split('.').collect();
    for i in 0..an.len().max(bn.len()) {
        let x = an.get(i).copied().unwrap_or("0");
        let y = bn.get(i).copied().unwrap_or("0");
        let o = cmp_ident(x, y);
        if o != Ordering::Equal {
            return o;
        }
    }
    match (ap, bp) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => {
            let xs: Vec<&str> = x.split('.').collect();
            let ys: Vec<&str> = y.split('.').collect();
            for i in 0..xs.len().max(ys.len()) {
                match (xs.get(i), ys.get(i)) {
                    (Some(p), Some(q)) => {
                        let o = cmp_ident(p, q);
                        if o != Ordering::Equal {
                            return o;
                        }
                    }
                    (Some(_), None) => return Ordering::Greater,
                    (None, Some(_)) => return Ordering::Less,
                    (None, None) => break,
                }
            }
            Ordering::Equal
        }
    }
}

pub fn is_newer(candidate: &str, current: &str) -> bool {
    compare(candidate, current) == Ordering::Greater
}

/// A version string the store accepts: starts with a digit, only digits, letters, '.', '-', '+'.
pub fn is_valid(v: &str) -> bool {
    let v = v.strip_prefix('v').unwrap_or(v);
    !v.is_empty()
        && v.len() <= 64
        && v.chars().next().is_some_and(|c| c.is_ascii_digit())
        && v.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering::*;

    #[test]
    fn numbers() {
        assert_eq!(compare("1.4.0", "1.3.9"), Greater);
        assert_eq!(compare("1.10.0", "1.9.0"), Greater);
        assert_eq!(compare("1.8", "1.8.0"), Equal);
        assert_eq!(compare("v2.0.0", "1.99.99"), Greater);
        assert_eq!(compare("0.1.0", "0.1.1"), Less);
    }

    #[test]
    fn prerelease() {
        assert_eq!(compare("1.5.0-beta.2", "1.5.0"), Less);
        assert_eq!(compare("1.5.0-beta.10", "1.5.0-beta.2"), Greater);
        assert_eq!(compare("1.5.0-alpha", "1.5.0-beta"), Less);
        assert_eq!(compare("1.5.0-beta", "1.4.9"), Greater);
        assert_eq!(compare("1.0.0+build5", "1.0.0"), Equal);
    }

    #[test]
    fn validity() {
        assert!(is_valid("1.4.0"));
        assert!(is_valid("v1.8"));
        assert!(!is_valid(""));
        assert!(!is_valid("../1"));
        assert!(!is_valid("latest"));
    }
}
