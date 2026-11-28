//! Truy vấn thành viên tổ chức dùng chung (`org_members`). Mọi hàm chạy trên kết nối ĐÃ gắn tổ chức (`Db::tenant`): RLS của
//! `org_members` chỉ cho thấy dòng của tổ chức đó, và câu lệnh vẫn lọc `org_id = trinity_org_id()` cho rõ.

use sqlx::PgConnection;
use trinity_auth::OrgRole;

/// Điều kiện SQL "người dùng `<cột>` là thành viên đang hoạt động của tổ chức hiện tại". Dùng `format!` với tên cột id người dùng.
pub fn active_member_sql(user_col: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = trinity_org_id() AND om.user_id = {user_col} \
         AND om.removed_at IS NULL AND om.status = 'active')"
    )
}

/// Vai trò của `user` nếu đang là thành viên hoạt động (không bị khoá, chưa bị xoá khỏi tổ chức).
pub async fn role_of(conn: &mut PgConnection, user: i32) -> Result<Option<OrgRole>, sqlx::Error> {
    let r: Option<String> = sqlx::query_scalar(
        "SELECT m.role FROM org_members m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = trinity_org_id() AND m.user_id = $1 AND m.removed_at IS NULL AND m.status = 'active'
           AND u.deleted_at IS NULL AND u.status = 'active'",
    )
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(r.as_deref().and_then(OrgRole::parse))
}

/// Chủ sở hữu chính của tổ chức hiện tại.
pub async fn owner_id(conn: &mut PgConnection) -> Result<Option<i32>, sqlx::Error> {
    sqlx::query_scalar("SELECT user_id FROM org_members WHERE org_id = trinity_org_id() AND role = 'owner' LIMIT 1")
        .fetch_optional(&mut *conn)
        .await
}

/// Số thành viên đang hoạt động (tính vào hạn mức người của gói).
pub async fn active_count(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT count(*) FROM org_members m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = trinity_org_id() AND m.removed_at IS NULL AND m.status = 'active' AND u.deleted_at IS NULL",
    )
    .fetch_one(&mut *conn)
    .await
}

/// Id các Admin/Owner đang hoạt động (người nhận thông báo quản trị), tăng dần.
pub async fn admin_ids(conn: &mut PgConnection) -> Result<Vec<i32>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT m.user_id FROM org_members m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = trinity_org_id() AND m.role IN ('owner', 'admin') AND m.removed_at IS NULL
           AND m.status = 'active' AND u.deleted_at IS NULL AND u.status = 'active' ORDER BY m.user_id",
    )
    .fetch_all(&mut *conn)
    .await
}
