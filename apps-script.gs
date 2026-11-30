// MFP Vouchers → General Ledger bridge.
// Paste this into the ledger sheet: Extensions → Apps Script. Then Deploy → New deployment → Web app,
// Execute as: Me, Who has access: Anyone. Copy the Web app URL into the voucher app's Settings.
// Only the voucher app knows the secret below, so nobody else can write to the sheet.
var SECRET = "PASTE_SECRET_HERE";

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    if (req.secret !== SECRET) throw new Error("Wrong secret: copy the Apps Script code again from the voucher app's Settings.");
    var input = req.input || {};
    var ss = input.spreadsheetId ? SpreadsheetApp.openById(input.spreadsheetId) : SpreadsheetApp.getActiveSpreadsheet();
    if (req.tool === "get_values") {
      out = { values: trimRows(ss.getRange(input.range).getDisplayValues()) };
    } else if (req.tool === "update_values") {
      var rows = input.values || [];
      if (rows.length) {
        var width = 0; rows.forEach(function (r) { width = Math.max(width, r.length); });
        var data = rows.map(function (r) {
          var x = r.slice(); while (x.length < width) x.push("");
          return x.map(cell);
        });
        var start = ss.getRange(input.range);
        start.getSheet().getRange(start.getRow(), start.getColumn(), data.length, width).setValues(data);
      }
      out = { updatedRows: rows.length };
    } else if (req.tool === "batch_clear_values") {
      (input.ranges || []).forEach(function (r) { ss.getRange(r).clearContent(); });
      out = { cleared: (input.ranges || []).length };
    } else if (req.tool === "ping") {
      out = { ok: true, name: ss.getName() };
    } else {
      throw new Error("Unknown action " + req.tool);
    }
  } catch (err) {
    out = { error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// Same as typing into the sheet: a leading ' keeps text as text, YYYY-MM-DD becomes a date.
function cell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v !== "string") return v;
  if (v.charAt(0) === "'") return v;
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return v;
}
function trimRows(rows) {
  var last = rows.length;
  while (last > 0 && rows[last - 1].join("") === "") last--;
  return rows.slice(0, last).map(function (r) {
    var n = r.length; while (n > 0 && r[n - 1] === "") n--; return r.slice(0, n);
  });
}
