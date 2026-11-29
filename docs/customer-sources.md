# Customer source and Page

## Which Page a customer came from

A customer created from Facebook (Messenger, a comment, or Lead Ads) is stored with the channel and the Page:
`contacts.source_channel = 'facebook'` and `contacts.source_page_id = facebook_pages.id` (a soft reference, no foreign key).
A customer created from a Zalo Official Account gets `source_channel = 'zalo_oa'`.

The Page name is read with a join every time, so renaming a Page shows the new name everywhere without touching customers.
If the Page row is gone the screens fall back to the plain source label.

Where it shows:

- Contact list (the "From ..." chip), contact detail (hero and summary), the inbox customer panel: `Facebook · <Page name>` or `Zalo OA`.
- Contact export (column "Nguồn") and the MCP tools `list_contacts`, `get_contact` and `fetch`: the same text.
- `GET /contacts` and `GET /contacts/:id` return `source_page: { channel, page_id, name }` next to `source`; the key is absent when the customer has no Page.
- Filter: `GET /contacts?source_page_id=<facebook_pages.id>` (also on the export). In the web filter the Pages are listed under "Source" as `Facebook · <Page name>`.

Migration `0037_nguon_khach_ghi_page` adds the two columns and backfills customers whose source is a Facebook source (the channel default sources,
or the source set on a Page or on a chat link) from their earliest Messenger conversation, otherwise from their Lead Ads receipt. It runs once per organization
and can be run again safely.

## Adding a new source

Sources are an organization list (Settings › Customer lists › Customer sources, `setting_options` group `contact_source`). Wherever a source is chosen
(new customer, customer detail, chat link, webhook source, Page settings) the picker accepts a typed name:

- Pick an existing source, or type a name that does not exist and choose "Create source ...".
- Creating a source is an organization setting, so the "Create" row only appears for people with the `contacts.catalog` permission (Admin and Owner).
  Everyone else can only pick existing sources.
- The internal code is generated from the name (accents removed, `a-z0-9_`); if it is taken, `_2`, `_3` ... is appended.
- A new source is a normal option: it appears in the contact filter, forms, exports and reports straight away. Sources are switched off, not deleted.
- MCP: `save_crm_option` with `list = sources` and a `label` creates a source (Admin); `list_crm_options` lists them.
