//! Bảng ca dùng chung TS ↔ Rust (K25): `server/contracts/cases/plan.json`, cột kết quả do
//! `services/crm/src/common/helpers/plan-cases.spec.ts` sinh từ `@trinity/rbac`. Bảng gói (hạn mức, tính năng gắn gói, chỗ người dùng)
//! không còn trong bảng ca này: nó nằm ở `trinity_db::plans` và được kiểm bằng test của crate đó (docs/chinh-sach-goi.md).

use serde_json::{Value, json};
use trinity_rbac::plan::{
    DEFAULT_OFF_FEATURES, ORG_FEATURES, RETIRED_ORG_FEATURE_KEYS, blank_system_features, resolve_org_features,
};

fn table() -> Value {
    let path = format!("{}/../../contracts/cases/plan.json", manifest_dir());
    serde_json::from_str(&std::fs::read_to_string(path).expect("đọc plan.json")).expect("plan.json hợp lệ")
}

fn rows<'a>(t: &'a Value, key: &str) -> &'a Vec<Value> {
    t[key].as_array().unwrap_or_else(|| panic!("thiếu nhóm {key}"))
}

#[test]
fn danh_muc_khoa_nhan_goi_khop_ban_ts() {
    let t = table();
    let f = &t["features"];
    let keys: Vec<Value> = ORG_FEATURES
        .iter()
        .map(|(k, l, g)| json!({"key": k, "label": l, "group": g}))
        .collect();
    assert_eq!(f["keys"], Value::Array(keys));
    assert_eq!(f["default_off"], json!(DEFAULT_OFF_FEATURES));
    assert_eq!(f["retired"], json!(RETIRED_ORG_FEATURE_KEYS));
    assert_eq!(f["blank"], blank_system_features().to_json());
}

#[test]
fn giai_cau_hinh_theo_bang_ca() {
    let t = table();
    let mut n = 0;
    for r in rows(&t, "resolve") {
        let blank = blank_system_features();
        let got = resolve_org_features(&r["raw"], r["blank"].as_bool().unwrap().then_some(&blank)).to_json();
        assert_eq!(got, r["out"], "resolve {r}");
        n += 1;
    }
    assert!(n >= 10);
}

/// Gốc crate lúc CHẠY: cargo đặt `CARGO_MANIFEST_DIR` khi chạy test. Không nhúng lúc biên dịch, vì các worktree dùng chung
/// `CARGO_TARGET_DIR` có thể dùng lại tệp thực thi do worktree khác biên dịch (đọc nhầm hợp đồng/migration của cây kia).
fn manifest_dir() -> String {
    std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| env!("CARGO_MANIFEST_DIR").to_owned())
}
