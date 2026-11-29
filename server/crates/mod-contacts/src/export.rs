//! `GET /contacts/export`: xlsx danh bạ toàn tổ chức (route chỉ Admin/Owner), áp bộ lọc giao diện đang chọn (`ContactsExportService`).
//!
//! Tối đa [`EXPORT_LIMIT`] khách MỚI NHẤT của tập đã lọc (vượt thì có dòng cảnh báo, không cắt lặng lẽ), trình bày theo
//! NV phụ trách → Khách hàng (so sánh chữ cái tiếng Việt). SĐT và SĐT phụ che khi `mask_phones`. Ô bắt đầu bằng `= + - @` được chống chèn công thức ở `trinity_docgen::xlsx`.
//!
//! Khác bản TS: tiêu đề cột nằm sau dòng mô tả khi có cảnh báo (bộ ghi xlsx chung K29 đặt dòng mô tả phía trên tiêu đề cột
//! thay vì chèn dòng 2 như `spliceRows`); nội dung ô giống.

use chrono::Utc;
use sqlx::{PgConnection, Postgres, QueryBuilder};
use trinity_db::types::Timestamp;
use trinity_docgen::xlsx::{Cell, Column, SheetSpec, write_xlsx};
use trinity_kernel::error::AppError;
use trinity_kernel::vi::{Collation, compare};
use trinity_kernel::vn_time::{VnDateStyle, format_vn_date};

use crate::filter::{ContactFilters, resolve};
use crate::list::derive_stage;
use crate::{db, phone_view};

/// Trần số dòng (bảo vệ bộ nhớ và thời gian của request).
pub const EXPORT_LIMIT: usize = 20_000;
const SORT_LAST: &str = "\u{ffff}";

#[derive(sqlx::FromRow)]
struct Row {
    full_name: Option<String>,
    zalo_account: Option<String>,
    created_at: Timestamp,
    phone: String,
    phone_2: Option<String>,
    gender: Option<String>,
    birthday: Option<Timestamp>,
    job_title: Option<String>,
    current_address: Option<String>,
    company_name: Option<String>,
    email: Option<String>,
    assignee: Option<String>,
    creator: Option<String>,
    source: Option<String>,
    stage: Option<String>,
    status: Option<String>,
}

fn columns() -> Vec<Column> {
    [
        ("STT", 6.0),
        ("Tên KH", 24.0),
        ("SĐT", 14.0),
        ("SĐT phụ", 14.0),
        ("Giai đoạn", 20.0),
        ("Trạng thái", 18.0),
        ("Nguồn", 16.0),
        ("Nhân viên phụ trách", 20.0),
        ("Ngày tạo", 14.0),
        ("Người khởi tạo", 20.0),
        ("Giới tính", 10.0),
        ("Ngày sinh", 14.0),
        ("Chức danh", 18.0),
        ("Địa chỉ hiện tại", 28.0),
        ("Công ty", 22.0),
        ("Email", 22.0),
        ("Zalo", 16.0),
    ]
    .into_iter()
    .map(|(h, w)| Column::new(h, w))
    .collect()
}

/// Tên file tải về: `khach-hang-<ngày UTC>.xlsx` (như `toISOString().slice(0, 10)` của bản TS).
pub fn export_filename(now: chrono::DateTime<Utc>) -> String {
    format!("khach-hang-{}.xlsx", now.format("%Y-%m-%d"))
}

/// Dựng bytes xlsx.
pub async fn export_xlsx(
    conn: &mut PgConnection,
    filters: &ContactFilters,
    mask_phones: bool,
) -> Result<Vec<u8>, AppError> {
    let wh = resolve(filters, !mask_phones);
    let mut qb = QueryBuilder::<Postgres>::new(format!(
        "SELECT c.full_name, c.zalo_account, c.created_at, c.phone, c.phone_2, c.gender, c.birthday,
           c.job_title, c.current_address, c.company_name, c.email, au.full_name AS assignee, cr.full_name AS creator,
           {} AS source, st.label AS stage, cs.label AS status
         FROM contacts c LEFT JOIN users au ON au.id = c.assigned_to LEFT JOIN users cr ON cr.id = c.created_by_id
         LEFT JOIN setting_options so ON so.id = c.source_id LEFT JOIN setting_options st ON st.id = c.stage_id
         LEFT JOIN setting_options cs ON cs.id = c.contact_status_id WHERE ",
        crate::SOURCE_LABEL_SQL
    ));
    wh.push_aliased(&mut qb);
    qb.push(" ORDER BY c.id DESC LIMIT ")
        .push_bind(i64::try_from(EXPORT_LIMIT + 1).unwrap_or(20_001));
    let mut rows: Vec<Row> = qb.build_query_as().fetch_all(&mut *conn).await.map_err(db)?;
    let truncated = rows.len() > EXPORT_LIMIT;
    rows.truncate(EXPORT_LIMIT);

    let key = |r: &Row| {
        (
            r.assignee.as_deref().unwrap_or(SORT_LAST).to_owned(),
            r.full_name.as_deref().unwrap_or(SORT_LAST).to_owned(),
        )
    };
    let mut keyed: Vec<((String, String), Row)> = rows.into_iter().map(|r| (key(&r), r)).collect();
    keyed.sort_by(|a, b| compare(&a.0.0, &b.0.0, Collation::Vi).then_with(|| compare(&a.0.1, &b.0.1, Collation::Vi)));

    let data: Vec<Vec<Cell>> = keyed
        .iter()
        .enumerate()
        .map(|(i, (_, r))| {
            let t = |s: Option<&str>| Cell::text(s.unwrap_or_default());
            let gender = r.gender.as_deref().map(|g| match g {
                "nam" => "Nam",
                "nu" => "Nữ",
                "khac" => "Khác",
                other => other,
            });
            vec![
                Cell::int(i64::try_from(i + 1).unwrap_or(0)),
                t(r.full_name.as_deref()),
                Cell::text(phone_view(mask_phones, Some(&r.phone)).unwrap_or_default()),
                Cell::text(phone_view(mask_phones, r.phone_2.as_deref()).unwrap_or_default()),
                Cell::text(derive_stage_label(r.stage.as_deref())),
                t(r.status.as_deref()),
                t(r.source.as_deref()),
                Cell::text(r.assignee.clone().unwrap_or_else(|| "Chưa gán".to_owned())),
                Cell::text(format_vn_date(r.created_at.0, VnDateStyle::DayMonthYear)),
                t(r.creator.as_deref()),
                t(gender),
                Cell::text(
                    r.birthday
                        .map(|b| format_vn_date(b.0, VnDateStyle::DayMonthYear))
                        .unwrap_or_default(),
                ),
                t(r.job_title.as_deref()),
                t(r.current_address.as_deref()),
                t(r.company_name.as_deref()),
                t(r.email.as_deref()),
                t(r.zalo_account.as_deref()),
            ]
        })
        .collect();

    let subtitle = truncated.then(|| {
        String::from(
            "⚠ Dữ liệu (trong bộ lọc đang chọn) vượt quá 20.000 bản ghi — file chỉ chứa 20.000 bản ghi MỚI NHẤT (trình bày theo NV phụ trách → Khách hàng). Thu hẹp bộ lọc để xem đầy đủ."
        )
    });
    write_xlsx(&[SheetSpec {
        name: "Khách hàng".to_owned(),
        title: None,
        subtitle,
        columns: columns(),
        rows: data,
    }])
    .map_err(AppError::internal)
}

fn derive_stage_label(label: Option<&str>) -> String {
    let json = label.map(|l| trinity_db::types::JsonValue(serde_json::json!({ "label": l })));
    derive_stage(json.as_ref()).0
}
