//! Bảng ca dùng chung TS ↔ Rust: `server/contracts/cases/rbac.json`, cột kết quả do `packages/rbac/src/roles-cases.spec.ts`
//! sinh từ `roles.ts`. Test này chạy cùng đầu vào qua [`OrgRole`] và so từng ca: vai trò nào qua được route khai mức nào,
//! và cờ `is_admin`/`is_owner` mà `/auth/me` trả.

use serde_json::{Value, json};
use trinity_rbac::{OrgRole, catalog};

fn table() -> Value {
    let path = format!("{}/../../contracts/cases/rbac.json", manifest_dir());
    serde_json::from_str(&std::fs::read_to_string(path).expect("đọc rbac.json")).expect("rbac.json hợp lệ")
}

fn rows<'a>(t: &'a Value, key: &str) -> &'a Vec<Value> {
    t[key].as_array().unwrap_or_else(|| panic!("thiếu nhóm {key}"))
}

/// Mức truy cập của route: `public` ai cũng qua (không cần đăng nhập), còn lại là vai trò tối thiểu.
fn allows(role: OrgRole, access: &str) -> Value {
    match access {
        "public" => json!(true),
        other => OrgRole::parse(other).map_or(Value::Null, |min| json!(role.at_least(min))),
    }
}

#[test]
fn bang_ca_khop_ban_ts() {
    let t = table();
    let mut bad = Vec::new();
    for r in rows(&t, "allows") {
        let role = OrgRole::parse(r["role"].as_str().unwrap()).unwrap();
        let got = allows(role, r["access"].as_str().unwrap());
        if got != r["out"] {
            bad.push(format!("{r} → Rust {got}"));
        }
    }
    for r in rows(&t, "flags") {
        let role = OrgRole::parse(r["role"].as_str().unwrap()).unwrap();
        let got = json!({ "is_admin": role.is_admin(), "is_owner": role.is_owner() });
        if got != r["out"] {
            bad.push(format!("{r} → Rust {got}"));
        }
    }
    assert!(bad.is_empty(), "{} ca lệch\n{}", bad.len(), bad.join("\n"));
    assert_eq!(rows(&t, "allows").len(), 12);
    assert_eq!(rows(&t, "flags").len(), 3);
}

#[test]
fn catalog_nap_duoc() {
    assert_eq!(catalog().roles, ["owner", "admin", "member"]);
    assert!(catalog().org_feature("contacts").is_some());
}

/// Gốc crate lúc CHẠY: cargo đặt `CARGO_MANIFEST_DIR` khi chạy test. Không nhúng lúc biên dịch, vì các worktree dùng chung
/// `CARGO_TARGET_DIR` có thể dùng lại tệp thực thi do worktree khác biên dịch (đọc nhầm hợp đồng/migration của cây kia).
fn manifest_dir() -> String {
    std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| env!("CARGO_MANIFEST_DIR").to_owned())
}
