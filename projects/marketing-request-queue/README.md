# Marketing Request Queue

A Google Apps Script web app where anyone in the company can file a marketing
request and upload their photos and collaterals. Files go straight into a
Google Drive folder (one sub-folder per request), and the request joins a
queue that everyone can see. That way people can see how much work Marketing
already has before they expect something done today.

## What it does

- **Upload goes to Drive.** Each request gets its own folder, named like
  `MKT-0031 · Tower B turnover photos`, inside your uploads folder.
- **Public queue dashboard.** It shows requests by status (Queued, In progress,
  For review, Done, On hold, Declined), each request's place in line, overdue
  items, completions in the last 30 days, average time to finish, and how many
  Critical slots are in use.
- **Priority with enforced lead times.** Counted in working days, skipping
  weekends and holidays:

  | Priority | Minimum lead time |
  |----------|-------------------|
  | Critical | 2 working days    |
  | Urgent   | 5 working days    |
  | Normal   | 10 working days   |

  The date picker won't accept anything earlier, and the server rejects it too.
- **Guards against "everything is Critical":**
  - Critical and Urgent requests need a written reason, and it's shown on the
    request.
  - Only **2** Critical requests can be open at once. When both slots are
    taken, the Critical option is turned off in the form.
  - Before submitting, people see how many requests are already in the queue
    and how many are ahead of theirs.
  - Marketing can downgrade a request or move its deadline. A note is
    required, and the requester sees "Was Critical" or "Moved from Dec 5" along
    with your note, and gets it by email.
- **Email notifications.** The requester gets an email when the request is
  received and when it changes. Marketing admins get an email for every new
  request, with a link to its files.
- **Privacy.** Everyone sees titles, teams, priorities, deadlines and statuses.
  Only the requester and Marketing can see the details, links and files.

The queue is stored in a Google Sheet you own, so you can also filter, export
or chart it there.

## Files

| File | What it is |
|------|------------|
| `Code.gs` | Backend: settings, validation, Drive uploads, Sheet storage, emails |
| `Index.html` | The whole interface: dashboard, request form, Marketing edit panel |
| `appsscript.json` | Manifest: time zone, permissions, web-app access |

Opening `Index.html` straight from your computer shows a **demo** with sample
data, so you can try it before deploying.

## Setup (about 10 minutes)

1. Go to <https://script.google.com> → **New project**. Name it
   "Marketing Request Queue".
2. Replace the contents of `Code.gs` with this folder's `Code.gs`.
3. **+ → HTML**, name it `Index` (no `.html`), and paste in `Index.html`.
4. **Project Settings** (gear icon) → tick **Show "appsscript.json" manifest
   file in editor**. Open `appsscript.json` and paste in this folder's version.
5. In `Code.gs`, edit the `CONFIG` block at the top:
   - `ADMIN_EMAILS`: your email and your teammates'. These people can manage
     requests.
   - `ALLOWED_DOMAIN`: your company's email domain, such as `yourcompany.com`.
   - `DRIVE_FOLDER_ID` (optional): paste the ID of an existing Drive folder.
     The ID is the part of the folder URL after `/folders/`. Leave it blank to
     create a new folder automatically.
   - `DEPARTMENTS`, `REQUEST_TYPES`, `HOLIDAYS`: change these to fit your
     company. Add the year's Philippine holidays to `HOLIDAYS`.
6. Pick **setup** from the function dropdown and click **Run**. Approve the
   permissions. The log prints links to the new Sheet and uploads folder.
7. **Deploy → New deployment → Web app**:
   - *Execute as:* **Me**. Uploads then land in **your** Drive.
   - *Who has access:* **Anyone within your organization**.
8. Copy the web-app URL and share it, for example in a pinned group-chat
   message or your email signature. From now on, send people this link instead
   of having them message you files directly.

> **After editing the code**, go to **Deploy → Manage deployments → Edit →
> Version: New version** so the live link picks up your changes.

## Day-to-day use (Marketing)

Click any row in the queue to open its panel. As an admin you can change the
**status**, **priority**, **deadline** and **assigned person**, and leave a
**note to the requester**. A note is required when you change the priority or
the deadline. Marking a request **Done** adds it to "Recently completed" and to
the 30-day completion count, which is the number that shows how much work
Marketing gets through.

## Limits

- Each file can be up to **20 MB** (`MAX_FILE_MB`). For larger videos, people
  paste a Drive or WeTransfer link in the **Links** field.
- Apps Script can send about 1,500 emails a day on Google Workspace, which is
  more than enough here.
- If you run several copies of the app, give each one its own Sheet and Drive
  folder.
