//! Server-side validation and reference lookup for model-name normalization.
//!
//! Mirrors `frontend/src/model-normalize.ts` `validateNormalizeRules` (itself
//! a port of octopus `modelnormalize.ValidateRules`). The console validates
//! before saving, but `POST /api/v1/settings` and the MCP `set_normalize_rules`
//! tool must enforce the SAME contract at the storage boundary — a bad rule
//! set would otherwise corrupt plaza family grouping and the AI route
//! generation family hints for every browser.
//!
//! Catalog lookup and validation share the same compiled rules. Channel
//! identifiers, routing and request records always use the original names.
//!
//! Known deliberate divergence: regex rules compile with the Rust `regex`
//! crate (no lookaround/backreferences), so a JS-valid pattern using those
//! features is rejected here. The frontend already documents save-time
//! validation as authoritative.

use chrono::{Datelike, NaiveDate};
use regex::{Regex, RegexBuilder};
use regex_syntax::hir::{Class, ClassUnicode, Hir, HirKind, Look};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// The three workspace-setting keys holding the rule lists.
pub const PREFIXES_KEY: &str = "model_normalize_router_prefixes";
pub const SUFFIXES_KEY: &str = "model_normalize_functional_suffixes";
pub const MAPPINGS_KEY: &str = "model_normalize_explicit_mappings";

pub fn is_normalize_key(key: &str) -> bool {
    matches!(key, PREFIXES_KEY | SUFFIXES_KEY | MAPPINGS_KEY)
}

/// Tokens that identify model families, capabilities or execution modes.
/// A cleanup suffix containing one of them would merge distinct models
/// (gpt-4o-mini into gpt-4o), so validation rejects such suffixes.
/// Keep in sync with `PROTECTED_MODEL_TOKENS` in model-normalize.ts.
const PROTECTED_MODEL_TOKENS: &[&str] = &[
    "air",
    "audio",
    "base",
    "chat",
    "coder",
    "embed",
    "embedding",
    "fast",
    "flash",
    "image",
    "instruct",
    "large",
    "lite",
    "max",
    "medium",
    "mini",
    "micro",
    "nano",
    "non-reasoning",
    "omni",
    "plus",
    "pro",
    "reasoning",
    "rerank",
    "reranker",
    "search",
    "searching",
    "small",
    "think",
    "thinking",
    "tiny",
    "turbo",
    "tts",
    "video",
    "vision",
    "vl",
    "big",
    "preview",
    "beta",
    "8k",
    "16k",
    "32k",
    "64k",
    "128k",
    "192k",
    "256k",
    "512k",
];

/// Builtin router prefixes — keep in sync with `BUILTIN_ROUTER_PREFIXES` in
/// model-normalize.ts. Empty rule lists fall back to these at display time,
/// so mapping stability/conflict checks must evaluate against them too.
const BUILTIN_ROUTER_PREFIXES: &[&str] = &[
    "dmxapi-",
    "dmxapl-",
    "agent-",
    "openai-",
    "anthropic-",
    "aihub-",
    "aihubmix-",
    "ahm-",
    "bai-",
    "auto-",
    "group-",
    "copilot-",
    "kilo-auto-",
    "cc-",
    "cloudflare-",
    "deepinfra-",
    "siliconflow-",
    "nvidia-",
    "zai-",
    "xiaomi-",
    "mm-",
    "\\[[^\\]]+\\]-?",
];

const COMPACT_DATE_SUFFIX: &str = r"-[0-9]{8}";
const DASHED_DATE_SUFFIX: &str = r"-[0-9]{4}-[0-9]{2}-[0-9]{2}";

/// Builtin functional suffixes — keep in sync with
/// `BUILTIN_FUNCTIONAL_SUFFIXES` in model-normalize.ts.
const BUILTIN_FUNCTIONAL_SUFFIXES: &[&str] = &[
    "-cc",
    "-free",
    "-:free",
    "-(free)",
    "-vip",
    "-ssvip",
    "-latest",
    "-guan",
    "-all",
    "-:batch",
    "-[0-9]+off",
    COMPACT_DATE_SUFFIX,
    DASHED_DATE_SUFFIX,
];

#[derive(Debug, Clone, Default)]
pub struct NormalizeRules {
    pub router_prefixes: Vec<String>,
    pub functional_suffixes: Vec<String>,
    pub explicit_mappings: Vec<(String, String)>,
}

/// Reads one rule list out of a settings map. Absent keys mean "keep the
/// stored value" for callers merging an update; the validator itself treats
/// absent lists as empty (the runtime falls back to builtins at display time).
pub fn rules_from_settings(settings: &HashMap<String, Value>) -> Result<NormalizeRules, String> {
    let strings = |key: &str| -> Result<Vec<String>, String> {
        match settings.get(key) {
            None | Some(Value::Null) => Ok(Vec::new()),
            Some(Value::Array(items)) => items
                .iter()
                .map(|item| {
                    item.as_str()
                        .map(str::to_string)
                        .ok_or_else(|| format!("{key} must be an array of strings"))
                })
                .collect(),
            Some(_) => Err(format!("{key} must be an array of strings")),
        }
    };
    let mappings = match settings.get(MAPPINGS_KEY) {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => {
            let mut mappings = Vec::new();
            for item in items {
                let variant = item.get("variant").and_then(Value::as_str).ok_or_else(|| {
                    format!("{MAPPINGS_KEY} entries need variant and canonical strings")
                })?;
                let canonical = item
                    .get("canonical")
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        format!("{MAPPINGS_KEY} entries need variant and canonical strings")
                    })?;
                mappings.push((variant.to_string(), canonical.to_string()));
            }
            mappings
        }
        Some(_) => return Err(format!("{MAPPINGS_KEY} must be an array of objects")),
    };
    Ok(NormalizeRules {
        router_prefixes: strings(PREFIXES_KEY)?,
        functional_suffixes: strings(SUFFIXES_KEY)?,
        explicit_mappings: mappings,
    })
}

/// Validates a candidate rule set. `Err` carries a human-readable reason safe
/// to return on the wire (400 / tool error). Mirrors the frontend validator's
/// checks in the same order.
pub fn validate(rules: &NormalizeRules) -> Result<(), String> {
    let mut seen_prefixes: HashSet<String> = HashSet::new();
    for (index, raw) in rules.router_prefixes.iter().enumerate() {
        let prefix = raw.trim();
        if prefix.is_empty() {
            return Err(format!("router prefix {} must not be empty", index + 1));
        }
        if prefix.contains('/') {
            return Err(format!("router prefix '{prefix}' must not contain '/'"));
        }
        if is_regex_rule(prefix) {
            if compile_regex(prefix, true).is_none() {
                return Err(format!("router prefix '{prefix}' is not a valid regex"));
            }
        } else if !"-/.:_])".contains(prefix.chars().last().unwrap()) {
            return Err(format!(
                "router prefix '{prefix}' must end with a separator (- / . : _ ] )"
            ));
        }
        if !seen_prefixes.insert(prefix.to_lowercase()) {
            return Err(format!("duplicate router prefix '{prefix}'"));
        }
    }
    for (index, raw) in rules.functional_suffixes.iter().enumerate() {
        let suffix = raw.trim();
        if suffix.is_empty() {
            return Err(format!("functional suffix {} must not be empty", index + 1));
        }
        if suffix.contains(['/', '\r', '\n', '\t']) {
            return Err(format!(
                "functional suffix '{suffix}' must not contain path or control characters"
            ));
        }
        let lower = suffix.to_lowercase();
        if lower.contains("\\d") && lower.contains(['k', 'm']) {
            return Err(format!(
                "functional suffix '{suffix}' looks like a context size and would merge distinct models"
            ));
        }
        let token = if is_regex_rule(suffix) {
            let invalid = || format!("functional suffix '{suffix}' is not a valid regex");
            compile_regex(suffix, false).ok_or_else(invalid)?;
            // Match the case folding in compile_regex, including inside classes.
            let hir = regex_syntax::ParserBuilder::new()
                .case_insensitive(true)
                .build()
                .parse(suffix)
                .map_err(|_| invalid())?;
            protected_suffix_token(&hir)
        } else {
            last_protected_token(&lower).map(|(token, _)| token)
        };
        if let Some(token) = token {
            return Err(format!(
                "functional suffix '{suffix}' contains protected model token '{token}'"
            ));
        }
    }
    let normalizer = ModelNormalizer::new(rules);
    let mut mappings_by_key = HashMap::new();
    for (index, (raw_variant, raw_canonical)) in rules.explicit_mappings.iter().enumerate() {
        let variant = raw_variant.trim();
        let canonical = raw_canonical.trim().to_lowercase();
        if variant.is_empty() || canonical.is_empty() {
            return Err(format!("explicit mapping {} must not be empty", index + 1));
        }
        if canonical.contains(['/', '[', ']']) || canonical.chars().any(char::is_whitespace) {
            return Err(format!(
                "mapping canonical '{canonical}' must be a bare model id (no path, brackets or whitespace)"
            ));
        }
        // Stability: normalizing the canonical name with the candidate rules
        // must be a fixed point, or the mapping would never be reachable.
        let (_, without_explicit) = normalizer.stripped_names(&canonical);
        if without_explicit != canonical {
            return Err(format!(
                "mapping canonical '{canonical}' is unstable: the rules would rewrite it to '{without_explicit}'"
            ));
        }
        let (router_base, base) = normalizer.stripped_names(variant);
        for key in [dot_dash_key(&router_base), dot_dash_key(&base)] {
            if key.is_empty() {
                return Err(format!("explicit mapping {} must not be empty", index + 1));
            }
            let (previous, _) = mappings_by_key
                .entry(key.clone())
                .or_insert_with(|| (canonical.clone(), index + 1));
            if previous != &canonical {
                return Err(format!(
                    "mapping conflict on '{key}': '{previous}' vs '{canonical}'"
                ));
            }
        }
    }

    // Check original names after conflicts, even for previously visited targets.
    // An alias resolving to itself (a-cc → a) is a valid fixed point.
    let mut checked = HashSet::new();
    for (index, (variant, canonical)) in rules.explicit_mappings.iter().enumerate() {
        let source = variant.trim().to_lowercase();
        let mut current = canonical.trim().to_lowercase();
        if source == current {
            return Err(format!(
                "explicit mapping {} maps '{source}' to itself",
                index + 1
            ));
        }
        if checked.contains(&current) {
            continue;
        }

        // Follow the same single hop as catalog lookup. Cache completed paths
        // so shared tails are traversed only once, without recursion.
        let mut path = HashSet::from([source]);
        while !checked.contains(&current) {
            let next = normalizer.names(&current).1;
            if next == current {
                path.insert(current);
                break;
            }
            if path.contains(&next) {
                // Stable targets have identical full and base lookup keys.
                let edge = mappings_by_key[&dot_dash_key(&current)].1;
                return Err(format!(
                    "explicit mapping {edge} closes a cycle at '{next}'"
                ));
            }
            path.insert(current);
            current = next;
        }
        checked.extend(path);
    }
    Ok(())
}

/// A rule is an explicit regex only when it contains regex metacharacters
/// (backslash, { } * + ? |). Bare letters stay literal.
fn is_regex_rule(rule: &str) -> bool {
    rule.contains(['\\', '{', '}', '*', '+', '?', '|'])
}

/// Compiles an anchored rule pattern; `prefix` anchors at the start, suffixes
/// at the end. Wrapped in a group so every '|' branch shares the anchor.
fn compile_regex(pattern: &str, prefix: bool) -> Option<regex::Regex> {
    let wrapped = if prefix {
        format!("^(?:{pattern})")
    } else {
        format!("(?:{pattern})$")
    };
    RegexBuilder::new(&wrapped)
        .case_insensitive(true)
        .build()
        .ok()
}

fn dot_dash_key(value: &str) -> String {
    value.trim().to_lowercase().replace('-', ".")
}

struct Rule {
    text: String,
    regex: Option<Regex>,
    at_regex: Option<Regex>,
    builtin_date_format: Option<&'static str>,
}

fn compile_rules(custom: &[String], defaults: &[&str], prefix: bool) -> Vec<Rule> {
    let compile = |value: &str| {
        let text = value.trim();
        let regex = if is_regex_rule(text) {
            compile_regex(text, prefix)
        } else {
            None
        };
        let at_regex = if !prefix && regex.is_some() && text.starts_with("-@") {
            compile_regex(&text[1..], false)
        } else {
            None
        };
        // A custom regex may intentionally strip arbitrary numeric IDs, even
        // when its text is identical to one of the builtin date patterns.
        let builtin_date_format = match (custom.is_empty() && !prefix, text) {
            (true, COMPACT_DATE_SUFFIX) => Some("-%Y%m%d"),
            (true, DASHED_DATE_SUFFIX) => Some("-%Y-%m-%d"),
            _ => None,
        };
        Rule {
            text: text.to_string(),
            regex,
            at_regex,
            builtin_date_format,
        }
    };
    if custom.is_empty() {
        defaults.iter().map(|text| compile(text)).collect()
    } else {
        custom.iter().map(|text| compile(text)).collect()
    }
}

pub(crate) struct ModelNormalizer {
    prefixes: Vec<Rule>,
    suffixes: Vec<Rule>,
    full: HashMap<String, String>,
    bases: HashMap<String, String>,
}

impl ModelNormalizer {
    fn without_mappings(rules: &NormalizeRules) -> Self {
        Self {
            prefixes: compile_rules(&rules.router_prefixes, BUILTIN_ROUTER_PREFIXES, true),
            suffixes: compile_rules(
                &rules.functional_suffixes,
                BUILTIN_FUNCTIONAL_SUFFIXES,
                false,
            ),
            full: HashMap::new(),
            bases: HashMap::new(),
        }
    }

    pub(crate) fn new(rules: &NormalizeRules) -> Self {
        let mut normalizer = Self::without_mappings(rules);
        for (variant, canonical) in &rules.explicit_mappings {
            let (router, base) = normalizer.stripped_names(variant);
            let canonical = canonical.trim().to_lowercase();
            normalizer
                .full
                .entry(dot_dash_key(&router))
                .or_insert_with(|| canonical.clone());
            normalizer
                .bases
                .entry(dot_dash_key(&base))
                .or_insert(canonical);
        }
        normalizer
    }

    fn stripped_names(&self, name: &str) -> (String, String) {
        let router = strip_path_and_router_prefix(name.trim(), &self.prefixes).to_lowercase();
        let base = strip_functional_suffixes(&router, &self.suffixes);
        (router, base.trim().to_string())
    }

    /// A dated snapshot may have its own price even when it shares a family
    /// with the base, so keep the spelling before suffix removal too.
    pub(crate) fn names(&self, name: &str) -> (String, String) {
        let (router, base) = self.stripped_names(name);
        let canonical = self
            .full
            .get(&dot_dash_key(&router))
            .or_else(|| self.bases.get(&dot_dash_key(&base)));
        (router, canonical.cloned().unwrap_or(base))
    }
}

fn char_len(value: &str) -> usize {
    value.chars().count()
}

fn skip_chars(value: &str, count: usize) -> String {
    value.chars().skip(count).collect()
}

fn ends_with_alphanumeric(value: &str) -> bool {
    value
        .chars()
        .next_back()
        .is_some_and(|c| c.is_alphanumeric())
}

/// Keeps the segment after the last '/', then removes one known router prefix
/// (case-insensitive). Mirrors `stripPathAndRouterPrefix`.
fn strip_path_and_router_prefix(name: &str, prefixes: &[Rule]) -> String {
    let mut result = match name.rfind('/') {
        Some(index) => name[index + 1..].to_string(),
        None => name.to_string(),
    };
    let lower = result.to_lowercase();
    for rule in prefixes {
        let prefix = rule.text.as_str();
        if prefix.is_empty() {
            continue;
        }
        if is_regex_rule(prefix) {
            if let Some(re) = &rule.regex
                && let Some(found) = re.find(&lower)
            {
                let matched = char_len(&lower[..found.end()]);
                if matched > 0 && matched < char_len(&result) {
                    result = skip_chars(&result, matched);
                    break;
                }
            }
            continue;
        }
        let prefix_lower = prefix.to_lowercase();
        if lower.starts_with(&prefix_lower) {
            result = skip_chars(&result, char_len(prefix));
            break;
        }
        if let Some(base) = prefix.strip_suffix('-')
            && !base.is_empty()
            && !ends_with_alphanumeric(base)
            && lower.starts_with(&base.to_lowercase())
        {
            let stripped = skip_chars(&result, char_len(base));
            result = stripped.trim_start_matches('-').to_string();
            break;
        }
    }
    result
}

/// Loops until no suffix matches. Mirrors `stripFunctionalSuffixes` +
/// `matchSuffixCandidate`: literal as-is / '-:' / '-(' forms, then regex
/// as-is / '-@' forms anchored at the end, with an empty-match guard.
fn strip_functional_suffixes(name: &str, suffixes: &[Rule]) -> String {
    // The router name is already lowercase. Protect the whole word even if
    // successive matches would remove it in pieces (e.g. "ni" then "-mi").
    let mut result = name;
    loop {
        let keep = last_protected_token(result).map_or(1, |(_, end)| end);
        let Some(base) = suffixes
            .iter()
            .filter_map(|rule| match_suffix_candidate(result, rule))
            .find(|base| base.len() >= keep)
        else {
            return result.to_string();
        };
        result = base;
    }
}

fn match_suffix_candidate<'a>(lower: &'a str, rule: &Rule) -> Option<&'a str> {
    if let Some(format) = rule.builtin_date_format {
        let found = rule.regex.as_ref()?.find(lower)?;
        if found.is_empty() || found.end() != lower.len() {
            return None;
        }
        // JS \d only matches ASCII. Chrono accepts year zero, but the
        // frontend's isValidModelDate requires a positive Gregorian year.
        let suffix = found.as_str();
        if suffix.is_ascii()
            && NaiveDate::parse_from_str(suffix, format).is_ok_and(|date| date.year() > 0)
        {
            return Some(&lower[..found.start()]);
        }
        return None;
    }
    let suffix = rule.text.to_lowercase();
    let alternate = suffix.starts_with("-:") || (suffix.starts_with("-(") && suffix.ends_with(')'));
    if !suffix.is_empty()
        && let Some(base) = lower.strip_suffix(&suffix)
        && !base.is_empty()
    {
        return Some(base);
    }
    if alternate
        && let Some(base) = lower.strip_suffix(&suffix[1..])
        && !base.is_empty()
    {
        return Some(base);
    }
    for re in rule.regex.iter().chain(&rule.at_regex) {
        if let Some(found) = re.find(lower)
            && !found.is_empty()
            && found.end() == lower.len()
        {
            return Some(&lower[..found.start()]);
        }
    }
    None
}

const MODEL_SEPARATORS: [char; 9] = ['-', '.', '_', ':', '@', '(', ')', '[', ']'];

/// The end byte of the rightmost protected word is the earliest safe cut.
fn last_protected_token(lower: &str) -> Option<(&str, usize)> {
    let mut end = lower.len();
    for word in lower.rsplit(MODEL_SEPARATORS) {
        if PROTECTED_MODEL_TOKENS.contains(&word) {
            return Some((word, end));
        }
        // All separators are one byte.
        end = end.checked_sub(word.len() + 1)?;
    }
    None
}

// Assertions depend only on the two neighbors of the current position.
// The text edge is distinct from punctuation: neither is a word character,
// but only the edge can satisfy an absolute start/end assertion.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Neighbor {
    Edge,
    AsciiWord,
    UnicodeWord,
    Other,
    Lf,
    Cr,
}

impl Neighbor {
    const ALL: [Self; 6] = [
        Self::Edge,
        Self::AsciiWord,
        Self::UnicodeWord,
        Self::Other,
        Self::Lf,
        Self::Cr,
    ];

    fn of(c: char) -> Self {
        match c {
            '\n' => Self::Lf,
            '\r' => Self::Cr,
            '_' | 'a'..='z' | 'A'..='Z' | '0'..='9' => Self::AsciiWord,
            _ if regex_syntax::is_word_character(c) => Self::UnicodeWord,
            _ => Self::Other,
        }
    }

    fn satisfies(self, look: Look, right: Self) -> bool {
        use Look::*;
        use Neighbor::*;
        let unicode_word = |c| matches!(c, AsciiWord | UnicodeWord);
        let left_word = unicode_word(self);
        let right_word = unicode_word(right);
        match look {
            Start => self == Edge,
            End => right == Edge,
            StartLF => matches!(self, Edge | Lf),
            EndLF => matches!(right, Edge | Lf),
            StartCRLF => matches!(self, Edge | Lf) || (self == Cr && right != Lf),
            EndCRLF => matches!(right, Edge | Cr) || (right == Lf && self != Cr),
            WordAscii => (self == AsciiWord) != (right == AsciiWord),
            WordAsciiNegate => (self == AsciiWord) == (right == AsciiWord),
            WordStartAscii => self != AsciiWord && right == AsciiWord,
            WordEndAscii => self == AsciiWord && right != AsciiWord,
            WordStartHalfAscii => self != AsciiWord,
            WordEndHalfAscii => right != AsciiWord,
            WordUnicode => left_word != right_word,
            WordUnicodeNegate => left_word == right_word,
            WordStartUnicode => !left_word && right_word,
            WordEndUnicode => left_word && !right_word,
            WordStartHalfUnicode => !left_word,
            WordEndHalfUnicode => !right_word,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Word {
    Prefix(&'static str),
    // Reachable, but only a separator can start a new protected word.
    Other,
    // The first completed word on this path wins if the path can finish.
    Candidate(&'static str, usize),
}

impl Word {
    fn priority(self) -> usize {
        match self {
            Self::Candidate(_, order) => order,
            _ => usize::MAX,
        }
    }

    fn protected(self) -> Option<&'static str> {
        match self {
            Self::Candidate(token, _) => Some(token),
            Self::Prefix(text) if PROTECTED_MODEL_TOKENS.contains(&text) => Some(text),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct SuffixPath {
    word: Word,
    left: Neighbor,
    right: [bool; Neighbor::ALL.len()],
}

impl SuffixPath {
    fn new(word: Word, left: Neighbor) -> Self {
        Self {
            word,
            left,
            right: [true; Neighbor::ALL.len()],
        }
    }

    fn allows(self, right: Neighbor) -> bool {
        self.right[right as usize]
    }

    fn constrain(&mut self, look: Look) -> bool {
        for right in Neighbor::ALL {
            self.right[right as usize] &= self.left.satisfies(look, right);
        }
        self.right.contains(&true)
    }
}

// Keep insertion order for diagnostics. An empty set means unreachable.
type Paths = Vec<SuffixPath>;

fn merge_paths(into: &mut Paths, states: impl IntoIterator<Item = SuffixPath>) -> bool {
    let mut changed = false;
    for state in states {
        if let Word::Candidate(..) = state.word {
            // Candidates with identical neighbors have identical continuations.
            if let Some(previous) = into.iter_mut().find(|p| {
                matches!(p.word, Word::Candidate(..))
                    && p.left == state.left
                    && p.right == state.right
            }) {
                if state.word.priority() < previous.word.priority() {
                    *previous = state;
                    changed = true;
                }
                continue;
            }
        } else if into.contains(&state) {
            continue;
        }
        into.push(state);
        changed = true;
    }
    changed
}

// Only relative diagnostic order matters. Absolute traversal positions must
// not prevent detection of cycles that create a fresh candidate on each lap.
fn cycle_key(paths: &Paths) -> Paths {
    let mut key = paths.clone();
    key.sort_by_key(|p| p.word.priority());
    for path in &mut key {
        if let Word::Candidate(_, order) = &mut path.word {
            *order = 0;
        }
    }
    key
}

fn protected_suffix_token(hir: &Hir) -> Option<&'static str> {
    // A suffix can start at the beginning or after any character.
    let mut paths = Neighbor::ALL
        .map(|left| SuffixPath::new(Word::Prefix(""), left))
        .to_vec();
    let mut order = 0;
    check_suffix(hir, &mut paths, &mut order);
    // Only now can we report the earliest feasible separator hit, followed
    // by words completed by the implicit end anchor in branch order.
    paths
        .iter()
        .filter(|p| p.allows(Neighbor::Edge))
        .filter_map(|p| p.word.protected().map(|token| (p.word.priority(), token)))
        .min_by_key(|&(order, _)| order)
        .map(|(_, token)| token)
}

// Only ASCII characters can extend a protected word or act as separators.
// For other code points one representative per word class suffices, even
// for a large or negated Unicode class.
fn class_characters(class: &Class) -> Vec<char> {
    let mut chars = Vec::new();
    match class {
        Class::Bytes(set) => {
            for range in set.iter() {
                chars.extend((range.start()..=range.end()).map(char::from));
            }
        }
        Class::Unicode(set) => {
            for range in set.iter() {
                chars.extend(range.start()..=range.end().min('\x7f'));
            }
            if !set.is_ascii() {
                static NON_ASCII: std::sync::LazyLock<[ClassUnicode; 2]> =
                    std::sync::LazyLock::new(|| {
                        [r"[\w--\x00-\x7f]", r"[\W--\x00-\x7f]"].map(|pattern| {
                            let hir = regex_syntax::parse(pattern).unwrap();
                            let HirKind::Class(Class::Unicode(set)) = hir.kind() else {
                                unreachable!()
                            };
                            set.clone()
                        })
                    });
                for kind in NON_ASCII.iter() {
                    let mut intersection = set.clone();
                    intersection.intersect(kind);
                    if let Some(range) = intersection.ranges().first() {
                        chars.push(range.start());
                    }
                }
            }
        }
    }
    chars
}

fn advance_token(paths: &mut Paths, chars: &[char], order: &mut usize) {
    let mut next = Paths::new();
    let mut ascii = [false; 128];
    let mut ordinary = [0; Neighbor::ALL.len()];
    for &c in chars {
        if c.is_ascii() {
            ascii[c as usize] = true;
        }
        if !MODEL_SEPARATORS.contains(&c) {
            ordinary[Neighbor::of(c) as usize] += 1;
        }
    }
    for separator in MODEL_SEPARATORS.into_iter().filter(|&c| ascii[c as usize]) {
        let right = Neighbor::of(separator);
        for path in paths.iter().filter(|p| p.allows(right)) {
            let word = match path.word {
                Word::Candidate(..) => path.word,
                Word::Prefix(text) if path.word.protected().is_some() => {
                    *order += 1;
                    Word::Candidate(text, *order)
                }
                _ => Word::Prefix(""),
            };
            merge_paths(&mut next, [SuffixPath::new(word, right)]);
        }
    }
    for path in paths.iter() {
        let mut remaining = ordinary;
        let word = if let Word::Prefix(prefix) = path.word {
            // Consume each distinct extension once, in protected list order.
            let mut available = ascii;
            for token in PROTECTED_MODEL_TOKENS {
                if let Some(rest) = token.strip_prefix(prefix)
                    && let Some(c) = rest.chars().next()
                    && available[c as usize]
                    && path.allows(Neighbor::of(c))
                {
                    available[c as usize] = false;
                    let right = Neighbor::of(c);
                    if !MODEL_SEPARATORS.contains(&c) {
                        remaining[right as usize] -= 1;
                    }
                    let extended = Word::Prefix(&token[..prefix.len() + 1]);
                    merge_paths(&mut next, [SuffixPath::new(extended, right)]);
                }
            }
            Word::Other
        } else {
            path.word
        };
        for right in Neighbor::ALL {
            if remaining[right as usize] > 0 && path.allows(right) {
                merge_paths(&mut next, [SuffixPath::new(word, right)]);
            }
        }
    }
    *paths = next;
}

/// The regex parser resolves scoped flags, escapes and class operations.
fn check_suffix(hir: &Hir, paths: &mut Paths, order: &mut usize) {
    if paths.is_empty() {
        return;
    }
    match hir.kind() {
        HirKind::Empty => {}
        HirKind::Look(look) => paths.retain_mut(|path| path.constrain(*look)),
        HirKind::Literal(lit) => {
            let Ok(text) = std::str::from_utf8(&lit.0) else {
                paths.clear();
                return;
            };
            for c in text.chars() {
                advance_token(paths, &[c], order);
            }
        }
        HirKind::Class(class) => advance_token(paths, &class_characters(class), order),
        HirKind::Capture(group) => check_suffix(&group.sub, paths, order),
        HirKind::Concat(parts) => {
            for part in parts {
                check_suffix(part, paths, order);
            }
        }
        HirKind::Alternation(branches) => {
            let mut joined = Paths::new();
            for branch in branches {
                let mut path = paths.clone();
                check_suffix(branch, &mut path, order);
                merge_paths(&mut joined, path);
            }
            *paths = joined;
        }
        HirKind::Repetition(rep) => {
            // Reach the exact minimum before taking any optional path.
            // Skip whole cycles instead of expanding a large written count.
            let mut remaining = rep.min;
            let mut seen = HashMap::new();
            while remaining > 0 {
                if remaining > 1
                    && let Some(previous) = seen.insert(cycle_key(paths), remaining)
                {
                    remaining %= previous - remaining;
                    if remaining == 0 {
                        break;
                    }
                }
                check_suffix(&rep.sub, paths, order);
                remaining -= 1;
            }
            // Each optional copy extends the union of all legal counts.
            // Stop at a fixed point of the finite path set. For unbounded
            // repeats keep the existing minimum/one-copy check and runtime guard.
            let max = rep.max.unwrap_or(rep.min.max(1));
            for _ in rep.min..max {
                let mut next = paths.clone();
                check_suffix(&rep.sub, &mut next, order);
                if !merge_paths(paths, next) {
                    break;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(prefixes: &[&str], suffixes: &[&str], mappings: &[(&str, &str)]) -> NormalizeRules {
        NormalizeRules {
            router_prefixes: prefixes.iter().map(|s| s.to_string()).collect(),
            functional_suffixes: suffixes.iter().map(|s| s.to_string()).collect(),
            explicit_mappings: mappings
                .iter()
                .map(|(a, b)| (a.to_string(), b.to_string()))
                .collect(),
        }
    }

    #[test]
    fn builtin_style_rules_pass() {
        let rules = rules(
            &["dmxapi-", "agent-", "\\[[^\\]]+\\]-?"],
            &["-cc", "-free", "-:free", "-(free)", "-\\d+off", "-\\d{8}"],
            &[("kimi-k2.5-cc", "kimi-k2.5")],
        );
        validate(&rules).unwrap();
    }

    #[test]
    fn protected_tokens_and_context_sizes_are_rejected() {
        assert!(validate(&rules(&[], &["-mini"], &[])).is_err());
        assert!(validate(&rules(&[], &["-thinking"], &[])).is_err());
        assert!(validate(&rules(&[], &["-\\d+k"], &[])).is_err());
        // The regex scaffolding must not hide the protected word.
        assert!(validate(&rules(&[], &["-(mini|nano)"], &[])).is_err());
        // -latest / -preview: preview is protected, latest is not.
        assert!(validate(&rules(&[], &["-latest"], &[])).is_ok());
        assert!(validate(&rules(&[], &["-preview"], &[])).is_err());
    }

    #[test]
    fn anchored_suffix_branches_preserve_protected_tokens() {
        for suffix in [
            "-vip$|-latest$",
            "-(?:vip|miniature)$",
            r"-mini\$|-vip$",
            "-[mini$]+",
            "-[mini$)]$|-vip$",
            r"-[\]mini$)]$|-vip$",
            "-[^]mini$)]$|-vip$",
            "-[[abc]mini$)]$|-vip$",
            // In extended mode the first ']' is literal even after whitespace.
            "(?x)-[ ]mini$)]$|-vip$",
            "(?x)-[]mini$)]$|-vip$",
            "(?x)-[^ ]mini$)]$|-vip$",
            "(?x:-[ ^ ]mini$)]$)|-vip$",
            r"-mini\\z|-vip$",
        ] {
            validate(&rules(&[], &[suffix], &[])).unwrap();
        }
        for suffix in [
            "-mini$|-vip$",
            "-(?:vip$|MINI$)",
            r"-(?:vip|mini\z)",
            "(?x:-[ ]mini$)]$)|-mini$",
            "(?x)(?-x:-[ ])|-mini$",
        ] {
            let error = validate(&rules(&[], &[suffix], &[])).unwrap_err();
            assert!(error.contains("protected model token 'mini'"), "{error}");
        }
    }

    #[test]
    fn regex_syntax_does_not_separate_adjacent_model_characters() {
        for (pattern, expanded, example) in [
            (
                "(?x) -[ab] mini $ | -vip $",
                "(?x) -amini $ | -bmini $ | -vip $",
                "-amini",
            ),
            ("-[ab]mini$|-vip$", "-amini$|-bmini$|-vip$", "-bmini"),
            ("-[a-z&&[ab]]mini$|-vip$", "-amini$|-bmini$|-vip$", "-amini"),
            (r"-(?:a|b)mini\z", r"-amini\z|-bmini\z", "-bmini"),
            (
                "-super(?:mini$|vip$)",
                "-supermini$|-supervip$",
                "-supermini",
            ),
            ("-mini(?:a|b)$", "-minia$|-minib$", "-minia"),
            (r"(?-x:-[ ]mini$)", "- mini$|-vip$", "- mini"),
        ] {
            for suffix in [pattern, expanded] {
                let rules = rules(&[], &[suffix], &[]);
                validate(&rules).unwrap();
                let re = compile_regex(suffix, false).unwrap();
                assert!(re.is_match(example), "{suffix}");
                assert!(!re.is_match("-mini"), "{suffix}");
                let normalizer = ModelNormalizer::new(&rules);
                assert_eq!(
                    normalizer.names(&format!("model{example}")).1,
                    "model",
                    "{suffix}"
                );
            }
        }
        for suffix in ["-[[a]&&[b]]$|-vip$", "-mini$", "-mini{2}$|-vip$"] {
            validate(&rules(&[], &[suffix], &[])).unwrap();
        }
    }

    #[test]
    fn protected_words_span_branches_and_zero_width_syntax() {
        for suffix in [
            "-mi(?:ni$|cro$)|-vip$",
            r"-\bmini$|-vip$",
            r"-mini\b$|-vip$",
            r"-mi\Bni$|-vip$",
            r"-mi(?:\b|\B)ni$|-vip$",
            "-mi(?i)ni$|-vip$",
            "(?m)-mini$|-vip$",
            "(?i)-MINI$",
            r"-(?:mini\z|vip)",
            "(?x)-m i n i $|-vip$",
            "-m(?:i|a)ni$|-vip$",
            "-m[IA]ni$|-vip$",
            "-mi(?i:ni)$|-vip$",
        ] {
            assert!(compile_regex(suffix, false).unwrap().is_match("-mini"));
            let error = validate(&rules(&[], &[suffix], &[])).unwrap_err();
            assert_eq!(
                error,
                format!("functional suffix '{suffix}' contains protected model token 'mini'")
            );
        }
        let error = validate(&rules(&[], &["(?x)-m#comment\nini$"], &[])).unwrap_err();
        assert!(error.contains("control characters"));
    }

    #[test]
    fn bounded_repetitions_reach_every_allowed_protected_prefix() {
        let mut missed = Vec::new();
        for suffix in [
            "-(?:mi|ni){1,2}$|-vip$",
            "-m[i-n]{2,3}$|-vip$",
            "-m[ni]{1,3}$|-vip$",
            "-(?:mi|ni)(?:mi|ni)?$|-vip$",
            "-m[i-n]{2}[i-n]?$|-vip$",
            "-m[ni][ni]?[ni]?$|-vip$",
            "-m[ni]{0,3}$|-vip$",
            "-m[ni]{1,3}i$|-vip$",
        ] {
            assert!(compile_regex(suffix, false).unwrap().is_match("-mini"));
            let result = validate(&rules(&[], &[suffix], &[]));
            if !result.is_err_and(|error| error.contains("protected model token 'mini'")) {
                missed.push(suffix);
            }
        }
        assert!(missed.is_empty(), "{missed:?}");
        for suffix in [
            "-m[ni]{1,2}$|-vip$",
            "-(?:mini){2}$|-vip$",
            "-mi(?:ni|ro){0}$|-vip$",
        ] {
            assert!(!compile_regex(suffix, false).unwrap().is_match("-mini"));
            validate(&rules(&[], &[suffix], &[])).unwrap();
        }
    }

    #[test]
    fn huge_counts_stop_at_repeated_prefix_states() {
        // Exercise the HIR traversal directly, independent of regex size limits.
        for (pattern, expected) in [
            ("-m[ni]{1,1000000000}$", Some("mini")),
            ("-m[ni]{1000000000}$", None),
            (r"-(?:mi\B|zz\b){1,1000000000}-mini$", Some("mini")),
            // Only the last copy can supply a viable candidate.
            (r"-(?:mini-\B|x-){1000000000}$", Some("mini")),
            (r"-(?:mini-\B|x-){1000000000}y$", None),
        ] {
            let hir = regex_syntax::parse(pattern).unwrap();
            assert_eq!(protected_suffix_token(&hir), expected);
        }
    }

    #[test]
    fn word_boundaries_exclude_impossible_protected_paths() {
        let mut rejected = Vec::new();
        for (suffix, example) in [
            (r"-(?:mi|zz-)\b(?:ni|-[ab])$|-vip$", "-zz-ni"),
            (r"-mi\b(?:ni|-[ab])$|-vip$", "-mi-a"),
            (r"-mi(?:\bni|crox)$|-vip$", "-microx"),
            ("-mi-[ab]$|-zz-ni$|-vip$", "-mi-b"),
            (r"-mini\B$|-vip$", "-vip"),
            (r"-\Bmini$|-vip$", "-vip"),
        ] {
            let regex = compile_regex(suffix, false).unwrap();
            assert!(regex.is_match(example), "{suffix}");
            assert!(!regex.is_match("-mini"), "{suffix}");
            let rules = rules(&[], &[suffix], &[]);
            if validate(&rules).is_err() {
                rejected.push(suffix);
            }
            assert_eq!(
                ModelNormalizer::new(&rules)
                    .names(&format!("model{example}"))
                    .1,
                "model"
            );
        }
        assert!(rejected.is_empty(), "{rejected:?}");
    }

    #[test]
    fn protected_suffixes_agree_with_their_feasible_branches() {
        for (pattern, expanded, samples, protected) in [
            (
                r"-(?:mi\B|zz\b)-mini$|-vip$",
                "-zz-mini$|-vip$",
                &["-zz-mini"][..],
                true,
            ),
            (
                r"-(?:mi\B|zz\b){1,2}-mini$|-vip$",
                "-zz-mini$|-mizz-mini$|-vip$",
                &["-zz-mini", "-mizz-mini"],
                true,
            ),
            (r"-zz\B(?:-mini$|x$)|-vip$", "-zzx$|-vip$", &["-zzx"], false),
            (
                r"-mi(?:ni-\B[ab]$|crox$)|-vip$",
                "-microx$|-vip$",
                &["-microx"],
                false,
            ),
            (
                "-mi(?:$ni|crox)$|-vip$",
                "-microx$|-vip$",
                &["-microx"],
                false,
            ),
            (
                r"-mi(?:\zni|crox)$|-vip$",
                "-microx$|-vip$",
                &["-microx"],
                false,
            ),
        ] {
            for suffix in [pattern, expanded] {
                let regex = compile_regex(suffix, false).unwrap();
                assert!(regex.is_match("-vip"), "{suffix}");
                assert!(!regex.is_match("-mini"), "{suffix}");
                assert!(!regex.is_match("-mini-a"), "{suffix}");
                let rules = rules(&[], &[suffix], &[]);
                let normalizer = ModelNormalizer::new(&rules);
                assert_eq!(normalizer.names("model-other").1, "model-other", "{suffix}");
                for sample in samples {
                    assert!(regex.is_match(sample), "{suffix} on {sample}");
                    let name = format!("model{sample}");
                    let expected = if protected { name.as_str() } else { "model" };
                    assert_eq!(normalizer.names(&name).1, expected, "{suffix}");
                }
                let result = validate(&rules);
                if protected {
                    assert!(
                        result.is_err_and(|e| e.contains("protected model token 'mini'")),
                        "{suffix}"
                    );
                } else {
                    result.unwrap();
                }
            }
        }
    }

    #[test]
    fn suffix_assertions_constrain_every_continuation() {
        for (suffix, sample, protected) in [
            (r"-(?:(?:zz|mi\B)\b|)-mini$|-vip$", "-zz-mini", true),
            (r"-(?:mi\B|zz\b){0,2}-mini$|-vip$", "--mini", true),
            (r"-zz\B(?:|\b)-mini$|-vip$", "-zz-mini", false),
            (r"-zz(?:\B|\b)\b-\bmini\b\z|-vip$", "-zz-mini", true),
            (r"-zz\b\B-\bmini$|-vip$", "-zz-mini", false),
            (r"-mini-(?:\B|\b)\B[ab]$|-vip$", "-mini-a", false),
            (r"-mini-(?:\b[ab]){0,1}\B[ab]$|-vip$", "-mini-ab", true),
            (r"-mini-[[a]&&[b]]$|-vip$", "-mini-a", false),
            (r"-mini$(?:|x)$|-vip$", "-mini", true),
            (r"-mini$\b\z|-vip$", "-mini", true),
            (r"-mini$\B(?:|x)$|-vip$", "-mini", false),
            (r"-mini$(?:-x|y)$|-vip$", "-mini-x", false),
            (r"-mini-\Ax$|-vip$", "-mini-x", false),
            (r"-mi(?:^ni|crox)$|-vip$", "-mini", false),
            (r"\A\bmini$|-vip$", "mini", true),
            (r"\A\Bmini$|-vip$", "mini", false),
            (r"-[甲乙]\b-mini$|-vip$", "-甲-mini", true),
            (r"-mini-\B[甲乙]$|-vip$", "-mini-甲", false),
            (r"-mini-(?-u:\B)[甲乙]$|-vip$", "-mini-甲", true),
            (r"(?m:-mini-$\n^x)|-vip$", "-mini-\nx", true),
            (r"(?mR:-mini-\r$\nx)|-vip$", "-mini-\r\nx", false),
            (r"(?mR:-mini-$\r\n^x)|-vip$", "-mini-\r\nx", true),
        ] {
            let regex = compile_regex(suffix, false).unwrap();
            assert_eq!(regex.is_match(sample), protected, "{suffix}");
            let result = validate(&rules(&[], &[suffix], &[]));
            if protected {
                assert!(
                    result.unwrap_err().contains("protected model token 'mini'"),
                    "{suffix}"
                );
            } else {
                result.unwrap();
            }
        }
    }

    #[test]
    fn diagnostics_report_the_first_viable_protected_word() {
        for (suffix, expected) in [
            ("-mi(?:ni$|cro$)|-vip$", "mini"),
            ("-mi(?:cro$|ni$)|-vip$", "micro"),
            ("-(?:mini|micro-)-x$|-vip$", "micro"),
            (r"-(?:mini-|micro_)(?:\Bzz$|\bzz$)|-vip$", "mini"),
            (r"-mini-\B[ab]$|-micro-zz$|-mini-zz$", "micro"),
            (r"-mini-\B[ab]$|-micro$|-vip$", "micro"),
        ] {
            let error = validate(&rules(&[], &[suffix], &[])).unwrap_err();
            assert!(
                error.contains(&format!("protected model token '{expected}'")),
                "{error}"
            );
        }
    }

    #[test]
    fn unbounded_repeats_keep_runtime_protection() {
        for suffix in ["-m[ni]+$|-vip$", "-(?:mi|ni){1,}$|-vip$"] {
            let rules = rules(&[], &[suffix], &[]);
            validate(&rules).unwrap();
            assert!(compile_regex(suffix, false).unwrap().is_match("-mini"));
            let normalizer = ModelNormalizer::new(&rules);
            assert_eq!(normalizer.names("model-mini-vip").1, "model-mini");
            assert_eq!(normalizer.names("model-vip").1, "model");
        }
    }

    #[test]
    fn all_protected_words_survive_stored_anchored_branches() {
        for token in PROTECTED_MODEL_TOKENS {
            for suffix in [format!("-{token}$|-vip$"), format!(r"-(?:vip|{token}\z)")] {
                let rules = rules(&[], &[&suffix], &[]);
                let error = validate(&rules).unwrap_err();
                assert!(error.contains("protected model token"), "{suffix}");
                let normalizer = ModelNormalizer::new(&rules);
                let variant = format!("model-{token}");
                assert_eq!(normalizer.names(&variant).1, variant, "{suffix}");
                assert_eq!(
                    normalizer.names(&format!("{variant}-vip")).1,
                    variant,
                    "{suffix}"
                );
                assert_eq!(normalizer.names("model-vip").1, "model", "{suffix}");
            }
        }
    }

    #[test]
    fn suffixes_cannot_cut_through_a_protected_word() {
        for suffixes in [&["-mi$|ni$|-vip$"][..], &["-mi", "ni", "-vip"]] {
            let normalizer = ModelNormalizer::new(&rules(&[], suffixes, &[]));
            assert_eq!(normalizer.names("模型-mini-vip").1, "模型-mini");
            assert_eq!(normalizer.names("gpt-4o-mini").1, "gpt-4o-mini");
            assert_eq!(normalizer.names("gpt-4o-vip").1, "gpt-4o");
        }
    }

    #[test]
    fn prefix_shape_is_enforced() {
        assert!(validate(&rules(&[""], &[], &[])).is_err());
        assert!(validate(&rules(&["vendor/x-"], &[], &[])).is_err());
        assert!(validate(&rules(&["noseparator"], &[], &[])).is_err());
        assert!(validate(&rules(&["dup-", "DUP-"], &[], &[])).is_err());
        assert!(validate(&rules(&["(unclosed"], &[], &[])).is_err());
        // Lookaround is JS-only; the Rust engine rejects it at save time.
        assert!(validate(&rules(&["(?=x)x-"], &[], &[])).is_err());
    }

    #[test]
    fn mapping_stability_and_conflicts_are_enforced() {
        // Canonical still carries a strippable suffix → unstable.
        assert!(validate(&rules(&[], &["-cc"], &[("a-cc", "b-cc")])).is_err());
        // Two variants folding to the same key with different canonicals.
        assert!(
            validate(&rules(
                &[],
                &["-cc"],
                &[
                    ("claude-opus-4-6", "claude-opus-4.6"),
                    ("claude.opus.4.6", "opus-4.6")
                ]
            ))
            .is_err()
        );
        // Same key, same canonical: not a conflict.
        validate(&rules(
            &[],
            &["-cc"],
            &[
                ("claude-opus-4-6-cc", "claude-opus-4.6"),
                ("claude-opus-4-6", "claude-opus-4.6"),
            ],
        ))
        .unwrap();
        assert!(validate(&rules(&[], &[], &[("x", "bad/name")])).is_err());
        assert!(validate(&rules(&[], &[], &[("", "x")])).is_err());
    }

    #[test]
    fn mapping_conflicts_precede_original_self_loops() {
        let conflict = rules(&[], &[], &[("a", "a"), ("A", "b")]);
        assert!(
            validate(&conflict)
                .unwrap_err()
                .contains("mapping conflict")
        );

        // A previous path may already have reached this fixed point.
        let self_loop = rules(&[], &[], &[("start", "a"), (" A ", " a ")]);
        assert_eq!(
            validate(&self_loop).unwrap_err(),
            "explicit mapping 2 maps 'a' to itself"
        );
    }

    #[test]
    fn mapping_cycles_are_rejected_in_either_order() {
        for pairs in [
            vec![("A", "a")],
            vec![("a", "b"), ("b", "a")],
            vec![("a-cc", "b"), ("b", "a")],
            vec![("a-５０off-cc", "b"), ("b", "a.５０off")],
            vec![("a-50off", "b"), ("b", "a")],
            vec![("openai-a", "b"), ("b", "a")],
            vec![("org/a", "b"), ("b", "a")],
            vec![("a-b", "c"), ("c", "a.b")],
            vec![("org/openai-a-cc", "b"), ("b", "c"), ("c", "a")],
        ] {
            let mut candidate = rules(&[], &[], &pairs);
            for _ in 0..2 {
                assert!(validate(&candidate).is_err(), "{candidate:?}");
                candidate.explicit_mappings.reverse();
            }
        }

        let chain = rules(&[], &[], &[("start", "a"), (" A ", "B"), ("b", " A ")]);
        assert_eq!(
            validate(&chain).unwrap_err(),
            "explicit mapping 3 closes a cycle at 'a'"
        );
    }

    #[test]
    fn mapping_fixed_points_and_chains_preserve_one_hop_lookup() {
        for pairs in [
            vec![("a-cc", "a")],
            vec![("a-b", "a.b")],
            vec![("a", "b"), ("b", "c")],
            vec![("a", "b"), ("c", "b")],
            vec![("a-５０off", "b"), ("b", "a")],
            vec![("a-50off-cc", "b"), ("b", "a.50off")],
        ] {
            let mut candidate = rules(&[], &[], &pairs);
            for _ in 0..2 {
                validate(&candidate).unwrap();
                let normalizer = ModelNormalizer::new(&candidate);
                for &(source, target) in &pairs {
                    assert_eq!(normalizer.names(source).1, target);
                }
                candidate.explicit_mappings.reverse();
            }
        }
    }

    #[test]
    fn merged_suffix_update_can_create_a_mapping_cycle() {
        let mut settings = HashMap::from([(
            MAPPINGS_KEY.to_string(),
            serde_json::json!([
                {"variant": "a-extra", "canonical": "b"},
                {"variant": "b", "canonical": "a"}
            ]),
        )]);
        validate(&rules_from_settings(&settings).unwrap()).unwrap();
        settings.insert(SUFFIXES_KEY.to_string(), serde_json::json!(["-extra"]));
        let merged = rules_from_settings(&settings).unwrap();
        assert!(validate(&merged).unwrap_err().contains("cycle"));
    }

    #[test]
    fn long_alias_chain_and_tail_cycle_are_checked_iteratively() {
        let mut candidate = NormalizeRules {
            explicit_mappings: (0..20_000)
                .map(|i| (format!("org/openai-m{i}-cc"), format!("m{}", i + 1)))
                .collect(),
            ..Default::default()
        };
        validate(&candidate).unwrap();
        candidate.explicit_mappings.last_mut().unwrap().1 = "m1234".to_string();
        assert!(validate(&candidate).unwrap_err().contains("cycle"));
        candidate.explicit_mappings.reverse();
        assert!(validate(&candidate).unwrap_err().contains("cycle"));
        candidate.explicit_mappings[0].1 = "m20000".to_string();
        validate(&candidate).unwrap();
    }

    #[test]
    fn bracket_prefix_strips_without_the_hyphen() {
        // '[官B]-' also matches '[官B]claude…' — the mapping key must fold both.
        let normalizer = ModelNormalizer::new(&rules(&["\\[[^\\]]+\\]-?"], &[], &[]));
        assert_eq!(
            dot_dash_key(&strip_path_and_router_prefix(
                "[官B]claude-opus-4-6",
                &normalizer.prefixes
            )),
            dot_dash_key(&strip_path_and_router_prefix(
                "[官B]-claude-opus-4-6",
                &normalizer.prefixes
            )),
        );
    }

    #[test]
    fn settings_shape_is_checked() {
        let mut settings = HashMap::new();
        settings.insert(PREFIXES_KEY.to_string(), serde_json::json!(["ok-"]));
        settings.insert(SUFFIXES_KEY.to_string(), serde_json::json!("not-an-array"));
        assert!(rules_from_settings(&settings).is_err());
        settings.insert(SUFFIXES_KEY.to_string(), serde_json::json!(["-cc"]));
        settings.insert(
            MAPPINGS_KEY.to_string(),
            serde_json::json!([{"variant": "a", "canonical": "b"}]),
        );
        let rules = rules_from_settings(&settings).unwrap();
        assert_eq!(
            rules.explicit_mappings,
            vec![("a".to_string(), "b".to_string())]
        );
        settings.insert(
            MAPPINGS_KEY.to_string(),
            serde_json::json!([{"variant": 3}]),
        );
        assert!(rules_from_settings(&settings).is_err());
    }

    #[test]
    fn empty_lists_fall_back_to_builtins_for_mapping_checks() {
        // The advertised default mode: empty lists mean the builtin rules.
        // A canonical the builtin -latest suffix would rewrite is unstable.
        assert!(validate(&rules(&[], &[], &[("v", "gpt-4o-latest")])).is_err());
        // Two variants the builtin dmxapi- prefix folds onto one key conflict.
        assert!(validate(&rules(&[], &[], &[("dmxapi-a", "a"), ("a", "b")])).is_err());
        // A canonical stable under the builtins passes with empty lists.
        validate(&rules(&[], &[], &[("v-cc", "gpt-4o")])).unwrap();
    }

    #[test]
    fn builtin_snapshot_suffixes_require_real_calendar_dates() {
        let normalizer = ModelNormalizer::new(&NormalizeRules::default());
        for date in ["20240229", "2024-11-20", "2000-02-29", "00010101"] {
            let model = format!("gpt-4o-{date}");
            assert_eq!(normalizer.names(&model), (model, "gpt-4o".to_string()));
        }
        for date in [
            "20249999",
            "20230229",
            "20240431",
            "2024-04-31",
            "1900-02-29",
            "0000-01-01",
            "２０２４０２２９",
        ] {
            let model = format!("gpt-4o-{date}");
            assert_eq!(normalizer.names(&model).1, model);
            assert_eq!(normalizer.names(&format!("openai-{model}-cc")).1, model);
        }
        assert!(validate(&rules(&[], &[], &[("x", "gpt-4o-20240229")])).is_err());
    }

    #[test]
    fn invalid_dates_remain_distinct_in_mapping_validation_and_lookup() {
        let dated = "gpt-4o-20249999";
        let base = "gpt-4o";
        let target = rules(&[], &[], &[("x", dated)]);
        validate(&target).unwrap();
        let normalizer = ModelNormalizer::new(&target);
        assert_eq!(normalizer.names("x").1, dated);
        assert_eq!(normalizer.names(dated).1, dated);
        assert_eq!(normalizer.names(base).1, base);

        for (mappings, expected_base) in [
            (vec![(dated, "x"), (base, "y")], "y"),
            (vec![(dated, "x")], base),
        ] {
            let source = rules(&[], &[], &mappings);
            validate(&source).unwrap();
            let normalizer = ModelNormalizer::new(&source);
            assert_eq!(normalizer.names(dated).1, "x");
            assert_eq!(normalizer.names(base).1, expected_base);
        }
    }

    #[test]
    fn custom_numeric_suffixes_do_not_require_calendar_dates() {
        let suffixes = [r"-\d{8}", r"-\d{4}-\d{2}-\d{2}"];
        let custom = rules(&[], &suffixes, &[]);
        validate(&custom).unwrap();
        let normalizer = ModelNormalizer::new(&custom);
        for model in ["gpt-4o-20249999", "gpt-4o-2023-02-29"] {
            assert_eq!(normalizer.names(model).1, "gpt-4o");
            assert!(validate(&rules(&[], &suffixes, &[("x", model)])).is_err());
        }
    }

    #[test]
    fn colon_and_at_alternates_keep_their_leading_character() {
        // '-:free' also matches ':free' (frontend suffix.slice(1)), NOT 'free'.
        // Canonical 'modelfree' does not end in ':free', so the mapping is stable.
        validate(&rules(&[], &["-:free"], &[("x", "modelfree")])).unwrap();
        // The ':free' alternate really strips: canonical 'model:free' is unstable.
        assert!(validate(&rules(&[], &["-:free"], &[("x", "model:free")])).is_err());
        // '-@\\d+' also matches '@\\d+' — not bare digits.
        validate(&rules(&[], &["-@\\d+"], &[("x", "model123")])).unwrap();
        assert!(validate(&rules(&[], &["-@\\d+"], &[("x", "model@123")])).is_err());
    }
}
