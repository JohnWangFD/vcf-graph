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

pub fn preview(content: &str) -> String {
    match validate(content) {
        Ok(parsed) => match parsed.reviews.first() {
            Some(entry) => format!("{} · {}", entry.time, entry.task),
            None => String::new(),
        },
        Err(_) => "(invalid yaml)".to_string(),
    }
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
}
