/**
 * Marketing Request Queue — Google Apps Script backend.
 *
 * Anyone in your company opens the web app, files a request, and uploads their
 * photos / collaterals. Files go straight into your Google Drive (one sub-folder
 * per request) and the request joins a public queue that everyone can see.
 *
 * Edit CONFIG below, then follow README.md to deploy.
 */

// ─────────────────────────────── SETTINGS ───────────────────────────────
const CONFIG = {
  APP_NAME: 'Marketing Request Queue',

  // People who can re-prioritise, move deadlines and change statuses.
  ADMIN_EMAILS: ['marketing.lead@yourcompany.com'],

  // Only accounts on this Google Workspace domain can submit. Leave '' to allow
  // any signed-in Google account that can open the app.
  ALLOWED_DOMAIN: 'yourcompany.com',

  // Drive folder that receives uploads (the ID is the last part of the folder
  // URL). Leave '' and the app creates "Marketing Request Uploads" in your Drive.
  DRIVE_FOLDER_ID: '',

  // Google Sheet that stores the queue. Leave '' and the app creates one.
  SPREADSHEET_ID: '',

  // Priority levels: minimum lead time in WORKING days, and sort order.
  PRIORITIES: [
    { name: 'Critical', days: 2,  rank: 1, needsReason: true,
      hint: 'Business is blocked or money/legal is at stake.' },
    { name: 'Urgent',   days: 5,  rank: 2, needsReason: true,
      hint: 'Tied to a fixed launch or event date this week or next.' },
    { name: 'Normal',   days: 10, rank: 3, needsReason: false,
      hint: 'Planned work. Most requests belong here.' },
  ],

  // How many Critical requests may be open at the same time.
  CRITICAL_CAP: 2,

  REQUEST_TYPES: [
    'Content syndication / Repost',
    'Social media post',
    'Poster / Print collateral',
    'Event material',
    'Video / Reel',
    'Email blast / EDM',
    'Website update',
    'Other',
  ],

  STATUSES: ['Queued', 'In Progress', 'For Review', 'Done', 'On Hold', 'Declined'],
  ACTIVE_STATUSES: ['Queued', 'In Progress', 'For Review'],

  DEPARTMENTS: ['Sales', 'Leasing', 'Property Management', 'HR', 'Finance',
                'Operations', 'Executive Office', 'Other'],

  // Working days (0 = Sunday … 6 = Saturday) and non-working holidays (yyyy-MM-dd).
  WORK_DAYS: [1, 2, 3, 4, 5],
  HOLIDAYS: [
    '2026-12-08', '2026-12-24', '2026-12-25', '2026-12-30', '2026-12-31',
    '2027-01-01',
  ],
  TIMEZONE: 'Asia/Manila',

  // Per-file upload limit. Bigger files: requesters paste a Drive/WeTransfer link.
  MAX_FILE_MB: 20,

  // Email the requester on submit / status change, and the admins on new requests.
  EMAIL_NOTIFICATIONS: true,
};
// ────────────────────────────────────────────────────────────────────────

const SHEET_NAME = 'Requests';
const HEADERS = [
  'ID', 'Submitted At', 'Requester Email', 'Requester Name', 'Department',
  'Title', 'Request Type', 'Description', 'Requested Priority', 'Priority',
  'Justification', 'Requested Deadline', 'Deadline', 'Status', 'Assigned To',
  'Marketing Note', 'Folder ID', 'File Count', 'Reference Links',
  'Updated At', 'Completed At',
];
const COL = HEADERS.reduce(function (m, h, i) { m[h] = i; return m; }, {});

// ───────────────────────────── Web entry point ─────────────────────────────

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(CONFIG.APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Everything the page needs on load (and after every change). */
function getAppData() {
  const me = currentUser_();
  const rows = readAll_();
  const today = today_();

  const active = rows.filter(function (r) { return isActive_(r.status); });
  sortQueue_(active);
  const position = {};
  active.forEach(function (r, i) { position[r.id] = i + 1; });

  const requests = rows.map(function (r) {
    return publicView_(r, me, position[r.id] || null, today);
  });

  return {
    user: me,
    today: today,
    config: {
      appName: CONFIG.APP_NAME,
      priorities: CONFIG.PRIORITIES,
      criticalCap: CONFIG.CRITICAL_CAP,
      types: CONFIG.REQUEST_TYPES,
      statuses: CONFIG.STATUSES,
      activeStatuses: CONFIG.ACTIVE_STATUSES,
      departments: CONFIG.DEPARTMENTS,
      maxFileMb: CONFIG.MAX_FILE_MB,
      earliest: CONFIG.PRIORITIES.reduce(function (m, p) {
        m[p.name] = addWorkDays_(today, p.days); return m;
      }, {}),
    },
    criticalOpen: countCriticalOpen_(rows),
    requests: requests,
  };
}

// ───────────────────────────── Requester actions ─────────────────────────────

/**
 * Step 1 of submitting: validate and create the queue entry + Drive folder.
 * Files are sent afterwards one at a time with uploadFile(), then finishRequest().
 */
function createRequest(form) {
  const me = currentUser_();
  if (!me.canSubmit) throw new Error('Please open this app with your company Google account.');

  const f = clean_(form);
  ['name', 'department', 'title', 'type', 'description', 'priority', 'deadline']
    .forEach(function (k) { if (!f[k]) throw new Error('Please fill in: ' + k + '.'); });

  const pr = priority_(f.priority);
  if (!pr) throw new Error('Unknown priority.');
  if (CONFIG.REQUEST_TYPES.indexOf(f.type) < 0) throw new Error('Unknown request type.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.deadline)) throw new Error('Invalid deadline.');

  const earliest = addWorkDays_(today_(), pr.days);
  if (f.deadline < earliest) {
    throw new Error(pr.name + ' requests need at least ' + pr.days +
      ' working days. The earliest deadline is ' + earliest + '.');
  }
  if (pr.needsReason && f.justification.length < 15) {
    throw new Error('Tell us why this is ' + pr.name + ' (at least a sentence).');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rows = readAll_();
    if (pr.name === 'Critical' && countCriticalOpen_(rows) >= CONFIG.CRITICAL_CAP) {
      throw new Error('All ' + CONFIG.CRITICAL_CAP + ' Critical slots are taken. ' +
        'Submit it as Urgent, or ask Marketing to free a slot.');
    }

    const id = nextId_(rows);
    const folder = uploadRoot_().createFolder(id + ' · ' + f.title.slice(0, 80));
    const now = new Date().toISOString();
    const row = [];
    row[COL['ID']] = id;
    row[COL['Submitted At']] = now;
    row[COL['Requester Email']] = me.email;
    row[COL['Requester Name']] = f.name;
    row[COL['Department']] = f.department;
    row[COL['Title']] = f.title;
    row[COL['Request Type']] = f.type;
    row[COL['Description']] = f.description;
    row[COL['Requested Priority']] = pr.name;
    row[COL['Priority']] = pr.name;
    row[COL['Justification']] = f.justification;
    row[COL['Requested Deadline']] = f.deadline;
    row[COL['Deadline']] = f.deadline;
    row[COL['Status']] = 'Queued';
    row[COL['Assigned To']] = '';
    row[COL['Marketing Note']] = '';
    row[COL['Folder ID']] = folder.getId();
    row[COL['File Count']] = 0;
    row[COL['Reference Links']] = f.links;
    row[COL['Updated At']] = now;
    row[COL['Completed At']] = '';
    sheet_().appendRow(row);
    return { id: id };
  } finally {
    lock.releaseLock();
  }
}

/** Step 2: one call per file. file = {name, mimeType, data: base64}. */
function uploadFile(id, file) {
  const me = currentUser_();
  const hit = findRow_(id);
  if (!hit) throw new Error('Request not found.');
  if (hit.rec.email !== me.email && !me.isAdmin) throw new Error('Not your request.');

  const bytes = Utilities.base64Decode(String(file.data || ''));
  if (bytes.length > CONFIG.MAX_FILE_MB * 1024 * 1024) {
    throw new Error(file.name + ' is over ' + CONFIG.MAX_FILE_MB + ' MB.');
  }
  const blob = Utilities.newBlob(bytes, file.mimeType || 'application/octet-stream',
    String(file.name || 'upload').slice(0, 200));
  DriveApp.getFolderById(hit.rec.folderId).createFile(blob);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cell = sheet_().getRange(hit.rowIndex, COL['File Count'] + 1);
    cell.setValue(Number(cell.getValue() || 0) + 1);
  } finally {
    lock.releaseLock();
  }
  return true;
}

/** Step 3: send notifications and return fresh data. */
function finishRequest(id) {
  const hit = findRow_(id);
  if (!hit) throw new Error('Request not found.');
  const data = getAppData();
  const mine = data.requests.filter(function (r) { return r.id === id; })[0];
  if (CONFIG.EMAIL_NOTIFICATIONS) {
    const url = ScriptApp.getService().getUrl();
    safeMail_(hit.rec.email, '[' + id + '] Received: ' + hit.rec.title,
      'Hi ' + hit.rec.name + ',\n\n' +
      'Your request is in the Marketing queue.\n\n' +
      'Priority: ' + hit.rec.priority + '\n' +
      'Deadline: ' + hit.rec.deadline + '\n' +
      'Position in queue: #' + (mine && mine.position) + '\n\n' +
      'Track it here: ' + url + '\n\n— Marketing');
    safeMail_(CONFIG.ADMIN_EMAILS.join(','), '[' + id + '] New ' + hit.rec.priority +
      ' request: ' + hit.rec.title,
      hit.rec.name + ' (' + hit.rec.department + ') filed a ' + hit.rec.type + ' request.\n\n' +
      'Deadline: ' + hit.rec.deadline + '\n' +
      (hit.rec.justification ? 'Why ' + hit.rec.priority + ': ' + hit.rec.justification + '\n' : '') +
      '\n' + hit.rec.description + '\n\nFiles: https://drive.google.com/drive/folders/' +
      hit.rec.folderId + '\nQueue: ' + url);
  }
  return data;
}

// ───────────────────────────── Marketing (admin) actions ─────────────────────────────

/** changes = {priority, deadline, status, assignedTo, note} */
function updateRequest(id, changes) {
  const me = currentUser_();
  if (!me.isAdmin) throw new Error('Only Marketing can update requests.');
  const c = clean_(changes);

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const hit = findRow_(id);
    if (!hit) throw new Error('Request not found.');
    const r = hit.rec;
    const sh = sheet_();
    const set = function (header, value) {
      sh.getRange(hit.rowIndex, COL[header] + 1).setValue(value);
    };
    const log = [];

    if (c.priority && c.priority !== r.priority) {
      if (!priority_(c.priority)) throw new Error('Unknown priority.');
      if (c.priority === 'Critical' && countCriticalOpen_(readAll_()) >= CONFIG.CRITICAL_CAP) {
        throw new Error('Critical slots are full.');
      }
      set('Priority', c.priority);
      log.push('Priority: ' + r.priority + ' → ' + c.priority);
    }
    if (c.deadline && c.deadline !== r.deadline) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(c.deadline)) throw new Error('Invalid deadline.');
      set('Deadline', c.deadline);
      log.push('Deadline: ' + r.deadline + ' → ' + c.deadline);
    }
    if ((log.length) && !c.note) {
      throw new Error('Add a note so the requester knows why the priority or deadline changed.');
    }
    if (c.status && c.status !== r.status) {
      if (CONFIG.STATUSES.indexOf(c.status) < 0) throw new Error('Unknown status.');
      set('Status', c.status);
      set('Completed At', c.status === 'Done' ? new Date().toISOString() : '');
      log.push('Status: ' + r.status + ' → ' + c.status);
    }
    if (typeof changes.assignedTo === 'string' && c.assignedTo !== r.assignedTo) {
      set('Assigned To', c.assignedTo);
    }
    if (typeof changes.note === 'string' && c.note !== r.note) {
      set('Marketing Note', c.note);
      if (c.note) log.push('Note from Marketing: ' + c.note);
    }
    set('Updated At', new Date().toISOString());

    if (CONFIG.EMAIL_NOTIFICATIONS && log.length) {
      safeMail_(r.email, '[' + id + '] Update: ' + r.title,
        'Hi ' + r.name + ',\n\nYour request was updated:\n\n• ' + log.join('\n• ') +
        '\n\nTrack it here: ' + ScriptApp.getService().getUrl() + '\n\n— Marketing');
    }
  } finally {
    lock.releaseLock();
  }
  return getAppData();
}

// ───────────────────────────── Helpers ─────────────────────────────

function currentUser_() {
  const email = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  const admins = CONFIG.ADMIN_EMAILS.map(function (e) { return e.toLowerCase(); });
  const domainOk = !CONFIG.ALLOWED_DOMAIN ||
    email.split('@')[1] === CONFIG.ALLOWED_DOMAIN.toLowerCase();
  return {
    email: email,
    isAdmin: admins.indexOf(email) >= 0,
    canSubmit: !!email && domainOk,
  };
}

function today_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/** Adds n working days (skipping weekends + holidays) to a yyyy-MM-dd string. */
function addWorkDays_(ymd, n) {
  const p = ymd.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  let added = 0;
  while (added < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    const iso = d.toISOString().slice(0, 10);
    if (CONFIG.WORK_DAYS.indexOf(d.getUTCDay()) >= 0 && CONFIG.HOLIDAYS.indexOf(iso) < 0) added++;
  }
  return d.toISOString().slice(0, 10);
}

function priority_(name) {
  return CONFIG.PRIORITIES.filter(function (p) { return p.name === name; })[0] || null;
}

function isActive_(status) { return CONFIG.ACTIVE_STATUSES.indexOf(status) >= 0; }

function countCriticalOpen_(rows) {
  return rows.filter(function (r) { return r.priority === 'Critical' && isActive_(r.status); }).length;
}

function sortQueue_(list) {
  const rank = function (r) { const p = priority_(r.priority); return p ? p.rank : 99; };
  list.sort(function (a, b) {
    return (rank(a) - rank(b)) ||
      (a.deadline < b.deadline ? -1 : a.deadline > b.deadline ? 1 : 0) ||
      (a.submittedAt < b.submittedAt ? -1 : 1);
  });
}

/** What the browser sees. Descriptions and files are only shown to the owner + Marketing. */
function publicView_(r, me, position, today) {
  const canSeeAll = me.isAdmin || r.email === me.email;
  return {
    id: r.id, submittedAt: r.submittedAt, name: r.name, department: r.department,
    title: r.title, type: r.type, requestedPriority: r.requestedPriority,
    priority: r.priority, justification: r.justification,
    requestedDeadline: r.requestedDeadline, deadline: r.deadline, status: r.status,
    assignedTo: r.assignedTo, note: r.note, fileCount: r.fileCount,
    updatedAt: r.updatedAt, completedAt: r.completedAt,
    position: position,
    overdue: isActive_(r.status) && r.deadline < today,
    mine: r.email === me.email,
    description: canSeeAll ? r.description : '',
    links: canSeeAll ? r.links : '',
    folderUrl: canSeeAll ? 'https://drive.google.com/drive/folders/' + r.folderId : '',
    email: me.isAdmin ? r.email : '',
  };
}

function clean_(obj) {
  const out = {};
  Object.keys(obj || {}).forEach(function (k) {
    out[k] = String(obj[k] == null ? '' : obj[k]).trim().slice(0, 5000);
  });
  ['name', 'department', 'title', 'type', 'description', 'priority', 'deadline',
   'justification', 'links', 'status', 'assignedTo', 'note']
    .forEach(function (k) { if (out[k] === undefined) out[k] = ''; });
  return out;
}

function nextId_(rows) {
  const max = rows.reduce(function (m, r) {
    const n = Number(String(r.id).replace(/\D/g, '')); return n > m ? n : m;
  }, 0);
  return 'MKT-' + ('000' + (max + 1)).slice(-4);
}

function safeMail_(to, subject, body) {
  if (!to) return;
  try {
    MailApp.sendEmail({ to: to, subject: subject, body: body, name: CONFIG.APP_NAME });
  } catch (e) {
    console.warn('Email failed: ' + e);
  }
}

function readAll_() {
  const sh = sheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEADERS.length).getDisplayValues()
    .filter(function (v) { return v[COL['ID']]; })
    .map(toRecord_);
}

function findRow_(id) {
  const sh = sheet_();
  const last = sh.getLastRow();
  if (last < 2) return null;
  const vals = sh.getRange(2, 1, last - 1, HEADERS.length).getDisplayValues();
  for (let i = 0; i < vals.length; i++) {
    if (vals[i][COL['ID']] === id) return { rowIndex: i + 2, rec: toRecord_(vals[i]) };
  }
  return null;
}

function toRecord_(v) {
  return {
    id: v[COL['ID']], submittedAt: v[COL['Submitted At']], email: v[COL['Requester Email']].toLowerCase(),
    name: v[COL['Requester Name']], department: v[COL['Department']], title: v[COL['Title']],
    type: v[COL['Request Type']], description: v[COL['Description']],
    requestedPriority: v[COL['Requested Priority']], priority: v[COL['Priority']],
    justification: v[COL['Justification']], requestedDeadline: v[COL['Requested Deadline']],
    deadline: v[COL['Deadline']], status: v[COL['Status']], assignedTo: v[COL['Assigned To']],
    note: v[COL['Marketing Note']], folderId: v[COL['Folder ID']],
    fileCount: Number(v[COL['File Count']] || 0), links: v[COL['Reference Links']],
    updatedAt: v[COL['Updated At']], completedAt: v[COL['Completed At']],
  };
}

function sheet_() {
  const props = PropertiesService.getScriptProperties();
  let ssId = CONFIG.SPREADSHEET_ID || props.getProperty('SPREADSHEET_ID');
  let ss;
  if (ssId) {
    ss = SpreadsheetApp.openById(ssId);
  } else {
    ss = SpreadsheetApp.create(CONFIG.APP_NAME + ' — Data');
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.getSheets()[0];
    sh.setName(SHEET_NAME);
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    // Store everything as plain text so Sheets never reformats dates or IDs.
    sh.getRange(1, 1, sh.getMaxRows(), HEADERS.length).setNumberFormat('@');
  }
  return sh;
}

function uploadRoot_() {
  const props = PropertiesService.getScriptProperties();
  const id = CONFIG.DRIVE_FOLDER_ID || props.getProperty('DRIVE_FOLDER_ID');
  if (id) return DriveApp.getFolderById(id);
  const folder = DriveApp.createFolder('Marketing Request Uploads');
  props.setProperty('DRIVE_FOLDER_ID', folder.getId());
  return folder;
}

/** Run once from the editor to create the Sheet + Drive folder and grant permissions. */
function setup() {
  sheet_();
  uploadRoot_();
  const props = PropertiesService.getScriptProperties();
  console.log('Sheet: https://docs.google.com/spreadsheets/d/' +
    (CONFIG.SPREADSHEET_ID || props.getProperty('SPREADSHEET_ID')));
  console.log('Uploads folder: https://drive.google.com/drive/folders/' +
    (CONFIG.DRIVE_FOLDER_ID || props.getProperty('DRIVE_FOLDER_ID')));
}
