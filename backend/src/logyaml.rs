//! Structured review log stored as `attachments/<uid>/log.yaml`.
//!
//! The file is edited by a human in the app and appended to by the app.
//! Appends never re-serialize the document: they splice a new entry block
//! into the existing text and re-validate the result.

use saphyr::{LoadableYamlNode, Scalar, Yaml};

#[derive(Clone, Debug, PartialEq)]
pub struct ReviewEntry {
    pub time: String,
    pub task: String,
    pub kind: String,
    pub id: Option<String>,
    pub feedback: Vec<String>,
}

#[derive(Debug, Default)]
pub struct ParsedLog {
    pub reviews: Vec<ReviewEntry>,
    pub properties: Vec<(String, String)>,
    pub warnings: Vec<String>,
}

#[derive(Debug)]
pub struct ValidationError {
    pub error: String,
    pub path: Option<String>,
}

impl ValidationError {
    fn syntax(e: saphyr::ScanError) -> Self {
        ValidationError { error: e.to_string(), path: None }
    }

    fn at(path: &str, message: &str) -> Self {
        ValidationError { error: message.to_string(), path: Some(path.to_string()) }
    }
}

pub fn empty_template() -> &'static str {
    "version: 1\nreviews:\nproperties: []\n"
}

/// `reviews:` must be block style so appends have an unambiguous insertion point.
fn flow_style_reviews(content: &str) -> bool {
    content.lines().any(|line| {
        let trimmed = line.trim_start();
        let Some(rest) = trimmed.strip_prefix("reviews") else { return false };
        let rest = rest.trim_start();
        let Some(rest) = rest.strip_prefix(':') else { return false };
        matches!(rest.trim_start().chars().next(), Some('[') | Some('{'))
    })
}

pub fn validate(content: &str) -> Result<ParsedLog, ValidationError> {
    if flow_style_reviews(content) {
        return Err(ValidationError::at("reviews", "reviews must be block style"));
    }
    let docs = Yaml::load_from_str(content).map_err(ValidationError::syntax)?;
    let mut out = ParsedLog::default();
    let Some(doc) = docs.first() else { return Ok(out) };
    if doc.is_null() {
        return Ok(out);
    }
    let Some(map) = doc.as_mapping() else {
        return Err(ValidationError { error: "top level must be a mapping".to_string(), path: None });
    };
    for (key, value) in map {
        let name = key.as_str().unwrap_or_default();
        match name {
            "version" => {
                if !matches!(value, Yaml::Value(Scalar::Integer(1))) {
                    out.warnings.push("version is not 1; saved as-is".to_string());
                }
            }
            "reviews" => {
                if value.is_null() {
                    continue;
                }
                let Some(items) = value.as_vec() else {
                    return Err(ValidationError::at("reviews", "reviews must be block style"));
                };
                for (i, item) in items.iter().enumerate() {
                    let (entry, mut warnings) = parse_review(item, i)?;
                    out.reviews.push(entry);
                    out.warnings.append(&mut warnings);
                }
            }
            "properties" => {
                if value.is_null() {
                    continue;
                }
                let Some(items) = value.as_vec() else {
                    return Err(ValidationError::at("properties", "properties must be a list"));
                };
                for (i, item) in items.iter().enumerate() {
                    out.properties.push(parse_property(item, i)?);
                }
            }
            other => out.warnings.push(format!("unexpected top-level key {:?}", other)),
        }
    }
    Ok(out)
}

fn parse_review(item: &Yaml, index: usize) -> Result<(ReviewEntry, Vec<String>), ValidationError> {
    let path = |field: &str| format!("reviews[{}].{}", index, field);
    let Some(map) = item.as_mapping() else {
        return Err(ValidationError {
            error: "each review must be a mapping".to_string(),
            path: Some(format!("reviews[{}]", index)),
        });
    };
    let mut time: Option<String> = None;
    let mut task: Option<String> = None;
    let mut kind = "manual".to_string();
    let mut id: Option<String> = None;
    let mut feedback: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    for (key, value) in map {
        match key.as_str().unwrap_or_default() {
            "time" => {
                let Some(text) = value.as_str() else {
                    return Err(ValidationError::at(&path("time"), "time must be a quoted string"));
                };
                if text.trim().is_empty() {
                    return Err(ValidationError::at(&path("time"), "time must not be empty"));
                }
                time = Some(text.to_string());
            }
            "task" => {
                let Some(text) = value.as_str() else {
                    return Err(ValidationError::at(&path("task"), "task must be a quoted string"));
                };
                if text.trim().is_empty() {
                    return Err(ValidationError::at(&path("task"), "task must not be empty"));
                }
                task = Some(text.to_string());
            }
            "kind" => {
                let Some(text) = value.as_str() else {
                    return Err(ValidationError::at(&path("kind"), "kind must be a string"));
                };
                if !matches!(text, "call" | "note" | "manual") {
                    return Err(ValidationError::at(
                        &path("kind"),
                        "kind must be one of call, note, manual",
                    ));
                }
                kind = text.to_string();
            }
            "id" => {
                if !value.is_null() {
                    let Some(text) = value.as_str() else {
                        return Err(ValidationError::at(&path("id"), "id must be a string"));
                    };
                    id = Some(text.to_string());
                }
            }
            "feedback" => {
                if value.is_null() {
                    continue;
                }
                let Some(items) = value.as_vec() else {
                    return Err(ValidationError::at(&path("feedback"), "feedback must be a list of strings"));
                };
                for entry in items {
                    let Some(text) = entry.as_str() else {
                        return Err(ValidationError::at(&path("feedback"), "feedback must be a list of strings"));
                    };
                    feedback.push(text.to_string());
                }
            }
            other => warnings.push(format!("unexpected key {:?} in reviews[{}]", other, index)),
        }
    }
    let Some(time) = time else {
        return Err(ValidationError::at(&path("time"), "time is required"));
    };
    let Some(task) = task else {
        return Err(ValidationError::at(&path("task"), "task is required"));
    };
    Ok((ReviewEntry { time, task, kind, id, feedback }, warnings))
}

fn parse_property(item: &Yaml, index: usize) -> Result<(String, String), ValidationError> {
    let path = |field: &str| format!("properties[{}].{}", index, field);
    let Some(map) = item.as_mapping() else {
        return Err(ValidationError {
            error: "each property must be a mapping".to_string(),
            path: Some(format!("properties[{}]", index)),
        });
    };
    let mut name: Option<String> = None;
    let mut value: Option<String> = None;
    for (key, node) in map {
        match key.as_str().unwrap_or_default() {
            "name" => {
                let Some(text) = node.as_str() else {
                    return Err(ValidationError::at(&path("name"), "name must be a string"));
                };
                name = Some(text.to_string());
            }
            "value" => {
                let Some(text) = node.as_str() else {
                    return Err(ValidationError::at(&path("value"), "value must be a string"));
                };
                value = Some(text.to_string());
            }
            _ => {}
        }
    }
    let Some(name) = name else {
        return Err(ValidationError::at(&path("name"), "name is required"));
    };
    let Some(value) = value else {
        return Err(ValidationError::at(&path("value"), "value is required"));
    };
    Ok((name, value))
}

#[derive(Debug)]
pub struct AppendOutcome {
    pub content: String,
    pub added: usize,
    pub skipped: usize,
    pub warnings: Vec<String>,
}

pub fn new_entry(time: String, task: String, kind: &str) -> ReviewEntry {
    ReviewEntry {
        id: Some(entry_id(&time)),
        time,
        task,
        kind: kind.to_string(),
        feedback: Vec::new(),
    }
}

fn entry_id(time: &str) -> String {
    let digits: String = time.chars().filter(|c| c.is_ascii_digit()).collect();
    let stamp = if digits.len() >= 14 {
        format!("{}-{}", &digits[0..8], &digits[8..14])
    } else {
        digits
    };
    let uuid = crate::generate_uuid_v4().replace('-', "");
    let short = uuid.get(0..8).unwrap_or("00000000");
    format!("{}-{}", stamp, short)
}

fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn entry_block(entry: &ReviewEntry, indent: usize) -> String {
    let pad = " ".repeat(indent);
    let field = " ".repeat(indent + 2);
    let mut out = format!("{}- time: {}\n", pad, quote(&entry.time));
    out.push_str(&format!("{}task: {}\n", field, quote(&entry.task)));
    out.push_str(&format!("{}kind: {}\n", field, quote(&entry.kind)));
    if let Some(id) = &entry.id {
        out.push_str(&format!("{}id: {}\n", field, quote(id)));
    }
    if !entry.feedback.is_empty() {
        out.push_str(&format!("{}feedback:\n", field));
        for item in &entry.feedback {
            out.push_str(&format!("{}- {}\n", " ".repeat(indent + 4), quote(item)));
        }
    }
    out
}

fn is_reviews_header(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("reviews") else { return false };
    let rest = rest.trim_start();
    let Some(rest) = rest.strip_prefix(':') else { return false };
    let rest = rest.trim();
    rest.is_empty() || rest == "null" || rest == "~" || rest.starts_with('#')
}

fn is_properties_header(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("properties") else { return false };
    rest.trim_start().starts_with(':')
}

fn item_indent(line: &str) -> Option<usize> {
    let indent = line.len() - line.trim_start().len();
    let rest = line.trim_start();
    if rest == "-" || rest.starts_with("- ") {
        Some(indent)
    } else {
        None
    }
}

fn same_entry(left: &ReviewEntry, right: &ReviewEntry) -> bool {
    match (&left.id, &right.id) {
        (Some(a), Some(b)) => a == b,
        _ => {
            left.kind == right.kind
                && left.time.trim() == right.time.trim()
                && left.task.trim() == right.task.trim()
        }
    }
}

pub fn append_entries(content: &str, entries: &[ReviewEntry]) -> Result<AppendOutcome, ValidationError> {
    let parsed = validate(content)?;
    let mut skipped = 0usize;
    let mut pending: Vec<&ReviewEntry> = Vec::new();
    for entry in entries {
        if parsed.reviews.iter().any(|existing| same_entry(existing, entry)) {
            skipped += 1;
        } else {
            pending.push(entry);
        }
    }
    if pending.is_empty() {
        return Ok(AppendOutcome {
            content: content.to_string(),
            added: 0,
            skipped,
            warnings: parsed.warnings,
        });
    }

    let lines: Vec<String> = content.lines().map(|line| line.to_string()).collect();
    let header = lines.iter().position(|line| is_reviews_header(line));
    let mut result = String::with_capacity(content.len() + 256);

    match header {
        Some(index) => {
            let mut end = index + 1;
            let mut indent = 2usize;
            let mut found_item = false;
            let mut cursor = index + 1;
            while cursor < lines.len() {
                let line = &lines[cursor];
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    cursor += 1;
                    continue;
                }
                if line.starts_with(' ') || line.starts_with('\t') {
                    if !found_item {
                        if let Some(value) = item_indent(line) {
                            indent = value;
                            found_item = true;
                        }
                    }
                    end = cursor + 1;
                    cursor += 1;
                    continue;
                }
                if let Some(value) = item_indent(line) {
                    if !found_item {
                        indent = value;
                        found_item = true;
                    }
                    end = cursor + 1;
                    cursor += 1;
                    continue;
                }
                break;
            }
            for (i, line) in lines.iter().enumerate() {
                if i == end {
                    for entry in &pending {
                        result.push_str(&entry_block(entry, indent));
                    }
                }
                result.push_str(line);
                result.push('\n');
            }
            if end >= lines.len() {
                for entry in &pending {
                    result.push_str(&entry_block(entry, indent));
                }
            }
        }
        None => {
            let insert_at = lines.iter().position(|line| is_properties_header(line));
            match insert_at {
                Some(index) => {
                    for (i, line) in lines.iter().enumerate() {
                        if i == index && result.is_empty() {
                            result.push_str("reviews:\n");
                            for entry in &pending {
                                result.push_str(&entry_block(entry, 2));
                            }
                        }
                        result.push_str(line);
                        result.push('\n');
                    }
                }
                None => {
                    if content.is_empty() {
                        result.push_str("version: 1\nreviews:\n");
                        for entry in &pending {
                            result.push_str(&entry_block(entry, 2));
                        }
                    } else {
                        result.push_str(content);
                        if !content.ends_with('\n') {
                            result.push('\n');
                        }
                        result.push_str("reviews:\n");
                        for entry in &pending {
                            result.push_str(&entry_block(entry, 2));
                        }
                    }
                }
            }
        }
    }

    let added = pending.len();
    let check = validate(&result).map_err(|_| ValidationError {
        error: "internal: append verification failed".to_string(),
        path: None,
    })?;
    let intact = check.reviews.len() == parsed.reviews.len() + added
        && parsed
            .reviews
            .iter()
            .zip(check.reviews.iter())
            .all(|(before, after)| same_entry(before, after));
    if !intact {
        return Err(ValidationError {
            error: "internal: append verification failed".to_string(),
            path: None,
        });
    }

    Ok(AppendOutcome { content: result, added, skipped, warnings: parsed.warnings })
}

pub fn preview(content: &str) -> String {
    match validate(content) {
        Ok(parsed) => match parsed.reviews.first() {
            Some(entry) => format!("{} · {}", entry.time, entry.task),
            None => String::new(),
        },
        Err(_) => "(invalid yaml)".to_string(),
    }
}

pub fn write_log_yaml(path: &std::path::Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if path.is_file() {
        let backup = path.with_extension("yaml.bak");
        std::fs::copy(path, backup)?;
    }
    let tmp = path.with_extension("yaml.tmp");
    std::fs::write(&tmp, content.as_bytes())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(src: &str) -> ParsedLog {
        validate(src).expect("should validate")
    }

    #[test]
    fn parses_valid_file() {
        let p = ok("version: 1\nreviews:\n  - time: \"2026-12-14 10:30\"\n    task: \"task name\"\n    kind: manual\n    feedback:\n      - f1\n      - f2\nproperties:\n  - name: a\n    value: b\n");
        assert_eq!(p.reviews.len(), 1);
        assert_eq!(p.reviews[0].feedback, vec!["f1", "f2"]);
        assert_eq!(p.properties, vec![("a".to_string(), "b".to_string())]);
        assert!(p.warnings.is_empty());
    }

    #[test]
    fn empty_reviews_is_ok() {
        assert_eq!(ok("version: 1\nreviews:\n").reviews.len(), 0);
    }

    #[test]
    fn empty_document_is_ok() {
        assert_eq!(ok("").reviews.len(), 0);
    }

    #[test]
    fn missing_time_is_error() {
        let e = validate("reviews:\n  - task: x\n").unwrap_err();
        assert_eq!(e.path.as_deref(), Some("reviews[0].time"));
    }

    #[test]
    fn empty_task_is_error() {
        let e = validate("reviews:\n  - time: \"2026-12-14\"\n    task: \"  \"\n").unwrap_err();
        assert_eq!(e.path.as_deref(), Some("reviews[0].task"));
    }

    #[test]
    fn feedback_must_be_sequence() {
        let e = validate("reviews:\n  - time: t\n    task: x\n    feedback: nope\n").unwrap_err();
        assert_eq!(e.path.as_deref(), Some("reviews[0].feedback"));
    }

    #[test]
    fn flow_style_reviews_is_error() {
        let e = validate("reviews: [{time: t, task: x}]\n").unwrap_err();
        assert_eq!(e.path.as_deref(), Some("reviews"));
    }

    #[test]
    fn duplicate_key_reports_line_and_column() {
        let e = validate("reviews:\n  - time: a\n    time: b\n    task: c\n").unwrap_err();
        let msg = e.error;
        assert!(msg.contains("line 3"), "got {msg}");
        assert!(msg.contains("column"), "got {msg}");
    }

    #[test]
    fn unknown_key_and_version_are_warnings() {
        let p = ok("version: 2\nreviews:\n  - time: t\n    task: x\n    tags: [a]\ntags: [b]\n");
        assert_eq!(p.warnings.len(), 3);
    }

    #[test]
    fn kind_must_be_known() {
        let e = validate("reviews:\n  - time: t\n    task: x\n    kind: weird\n").unwrap_err();
        assert_eq!(e.path.as_deref(), Some("reviews[0].kind"));
    }

    #[test]
    fn tabs_are_rejected() {
        assert!(validate("reviews:\n\t- time: t\n\t  task: x\n").is_err());
    }

    #[test]
    fn properties_must_be_name_value_pairs() {
        let e = validate("properties:\n  - name: a\n").unwrap_err();
        assert_eq!(e.path.as_deref(), Some("properties[0].value"));
    }

    #[test]
    fn preview_uses_first_review() {
        assert_eq!(
            preview("reviews:\n  - time: \"2026-12-14 10:30\"\n    task: Call John\n"),
            "2026-12-14 10:30 · Call John"
        );
        assert_eq!(preview("reviews: [\n"), "(invalid yaml)");
        assert_eq!(preview(""), "");
    }

    #[test]
    fn quote_escapes_yaml_specials() {
        assert_eq!(quote("call: John #1"), "\"call: John #1\"");
        assert_eq!(quote("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(quote("back\\slash"), "\"back\\\\slash\"");
        assert_eq!(quote("a\nb"), "\"a\\nb\"");
        assert_eq!(quote("  中文  "), "\"  中文  \"");
    }

    #[test]
    fn appends_into_empty_reviews_and_keeps_comments() {
        let src = "# my log\nreviews:\n# keep me\nproperties:\n  - name: a\n    value: b\n";
        let out = append_entries(
            src,
            &[new_entry("2026-12-14 10:30:00".into(), "Task: one".into(), "note")],
        )
        .unwrap();
        assert_eq!(out.added, 1);
        assert!(out.content.contains("# my log"));
        assert!(out.content.contains("# keep me"));
        assert!(out.content.contains("task: \"Task: one\""));
        assert_eq!(validate(&out.content).unwrap().reviews.len(), 1);
    }

    #[test]
    fn append_preserves_existing_entries_and_their_indentation() {
        let src = "reviews:\n- time: \"2026-12-13 09:00\"\n  task: old\n";
        let out = append_entries(
            src,
            &[new_entry("2026-12-14 10:30:00".into(), "new".into(), "note")],
        )
        .unwrap();
        let p = validate(&out.content).unwrap();
        assert_eq!(p.reviews[0].task, "old");
        assert_eq!(p.reviews[1].task, "new");
        assert!(out.content.contains("\n- time: \"2026-12-14 10:30:00\""));
    }

    #[test]
    fn creates_file_when_absent() {
        let out = append_entries(
            "",
            &[new_entry("2026-12-14 10:30:00".into(), "x".into(), "note")],
        )
        .unwrap();
        assert!(out.content.starts_with("version: 1\nreviews:\n"));
        assert_eq!(validate(&out.content).unwrap().reviews.len(), 1);
    }

    #[test]
    fn dedupes_by_id_and_skips() {
        let e = new_entry("2026-12-14 10:30:00".into(), "x".into(), "call");
        let first = append_entries("", std::slice::from_ref(&e)).unwrap();
        let second = append_entries(&first.content, std::slice::from_ref(&e)).unwrap();
        assert_eq!((second.added, second.skipped), (0, 1));
        assert_eq!(second.content, first.content);
    }

    #[test]
    fn same_minute_calls_have_distinct_ids() {
        let a = new_entry("2026-12-14 10:30:00".into(), "INCOMING John".into(), "call");
        let b = new_entry("2026-12-14 10:30:00".into(), "INCOMING John".into(), "call");
        assert_ne!(a.id, b.id);
    }

    #[test]
    fn dedupes_by_triple_when_id_absent() {
        let src = "reviews:\n  - time: \"2026-12-14 10:30\"\n    task: x\n";
        let e = ReviewEntry {
            time: "2026-12-14 10:30".into(),
            task: "x".into(),
            kind: "manual".into(),
            id: None,
            feedback: vec![],
        };
        let out = append_entries(src, &[e]).unwrap();
        assert_eq!((out.added, out.skipped), (0, 1));
    }

    #[test]
    fn invalid_source_is_rejected() {
        assert!(append_entries("reviews: [\n", &[]).is_err());
    }

    #[test]
    fn write_keeps_one_backup() {
        let dir = std::env::temp_dir().join(format!("logyaml-write-{}", crate::generate_uuid_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("log.yaml");
        write_log_yaml(&path, "reviews:\n").unwrap();
        write_log_yaml(&path, "reviews:\n  - time: t\n    task: x\n").unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("log.yaml.bak")).unwrap(), "reviews:\n");
        assert!(std::fs::read_to_string(&path).unwrap().contains("task: x"));
        assert!(!path.with_extension("yaml.tmp").exists());
        std::fs::remove_dir_all(&dir).ok();
    }
}
