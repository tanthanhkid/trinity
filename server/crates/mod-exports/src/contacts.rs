//! Xuất danh bạ nền: payload (bộ lọc đã chốt lúc xếp việc) và hàm dựng tệp.

use chrono::Utc;
use mod_contacts::export::{export_filename, export_xlsx};
use mod_contacts::filter::ContactFilters;
use serde_json::{Value, json};
use trinity_db::{CompanyRef, Db};

use crate::{ExportFile, XLSX_TYPE};

pub const KIND: &str = "contacts";

/// Payload của việc `export.run` loại danh bạ.
pub fn payload(export_id: i64, filters: &ContactFilters) -> Result<Value, serde_json::Error> {
    Ok(json!({
        "export_id": export_id,
        "kind": KIND,
        "filters": serde_json::to_value(filters)?,
    }))
}

/// Dựng xlsx bằng đúng hàm của `GET /contacts/export` (tệp nền giống tệp trực tiếp).
pub async fn build(db: &Db, company: i32, payload: &Value) -> Result<ExportFile, String> {
    let company = CompanyRef::new(i64::from(company)).map_err(|_| "mã công ty không hợp lệ".to_owned())?;
    let filters: ContactFilters = serde_json::from_value(payload.get("filters").cloned().unwrap_or(Value::Null))
        .map_err(|e| format!("bộ lọc hỏng: {e}"))?;
    let tenant = db.tenant(company).await.map_err(|e| e.to_string())?;
    let mut cn = tenant.acquire().await.map_err(|e| e.to_string())?;
    let data = export_xlsx(&mut cn, &filters, false).await.map_err(|e| e.to_string())?;
    Ok(ExportFile {
        filename: export_filename(Utc::now()),
        content_type: XLSX_TYPE,
        data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bo_loc_di_va_ve_qua_payload() {
        let f: ContactFilters = serde_json::from_value(json!({
            "source_id": 4, "search": "an", "created_from": "2026-01-01", "lead_label": "hot"
        }))
        .unwrap();
        let p = payload(7, &f).unwrap();
        assert_eq!(
            (p["export_id"].as_i64(), p["kind"].as_str()),
            (Some(7), Some("contacts"))
        );
        let back: ContactFilters = serde_json::from_value(p["filters"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&back).unwrap(), serde_json::to_value(&f).unwrap());
        assert_eq!(back.source_id, Some(4));
        assert_eq!(back.search.as_deref(), Some("an"));
    }
}
