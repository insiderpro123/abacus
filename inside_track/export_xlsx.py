"""Inside Track V2: the Excel export behind the Export button.

Three sheets: Packages (one row per package, inputs and the worked figures), Cash by month
and Revenue by month (one row per package, one column per month, confidence-weighted, the
same numbers as the grid). Plain values, no formulas.
"""
from __future__ import annotations

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from . import model

HEAD = Font(bold=True, color="FFFFFF")
FILL = PatternFill("solid", fgColor="0B2A4A")
MONEY = '#,##0;(#,##0);"-"'


def _head(ws, cols):
    ws.append(cols)
    for c in ws[1]:
        c.font, c.fill = HEAD, FILL
        c.alignment = Alignment(vertical="center", wrap_text=True)
    ws.freeze_panes = "C2"
    ws.row_dimensions[1].height = 30


def write(data: dict, fh) -> None:
    pkgs = data["packages"]
    res = model.compute(pkgs)
    people = {p["name"]: p["code"] for p in data.get("settings", {}).get("people", [])}
    wb = Workbook()

    ws = wb.active
    ws.title = "Packages"
    cols = ["ID", "Customer", "Package", "Stage", "Owner", "Owner code", "RAG", "Type", "Spend in scope",
            "Impact", "On the table", "Gainshare %", "Fee / amount", "Partner", "Partner fee %",
            "Revenue (net)", "Confidence %", "Weighted revenue", "Start date", "End date", "Duration (days)",
            "Payment pattern", "No. payments", "Weeks end to first payment", "Part of drawdown",
            "Drawdown offset", "Exclude from TTV", "Nullified", "Notes", "Updated", "Updated by"]
    _head(ws, cols)
    for p in sorted(pkgs, key=lambda p: (model.STAGES.index(p.get("stage", "Pipeline")), p.get("customer", ""), p["id"])):
        r = res[p["id"]]
        ws.append([p["id"], p.get("customer"), p.get("name"), p.get("stage"), p.get("owner"),
                   people.get(p.get("owner"), ""), p.get("rag"), p.get("type"), p.get("scope"), p.get("impact"),
                   p.get("ott"), p.get("gainshare_pct") if p.get("type") == "Gainshare" else None,
                   p.get("fee") if p.get("type") != "Gainshare" else None, p.get("partner") or None,
                   p.get("partner_pct") if p.get("partner") else None, round(r["revenue"], 2),
                   p.get("confidence"), round(r["weighted"], 2),
                   model.parse_date(p.get("start")), model.parse_date(p.get("end")), model.duration_days(p),
                   p.get("pattern"), p.get("payments_n") if p.get("pattern") in ("Monthly", "Quarterly") else None,
                   p.get("weeks_to_pay") if p.get("pattern") != "Custom" else None,
                   "Yes" if p.get("part_of_drawdown") else "",
                   {"early": "Earliest first", "late": "Latest first", "none": "Fixed months"}.get(p.get("offset"))
                   if p.get("type") == "Drawdown" else None,
                   "Yes" if p.get("exclude_ttv") else "", "Yes" if p.get("nullified") else "", p.get("notes") or None,
                   p.get("updated"), p.get("updated_by")])
    for col in (9, 10, 11, 13, 16, 18):
        for c in ws.iter_cols(min_col=col, max_col=col, min_row=2):
            for cell in c:
                cell.number_format = MONEY
    for col in (19, 20):
        for c in ws.iter_cols(min_col=col, max_col=col, min_row=2):
            for cell in c:
                cell.number_format = "dd mmm yyyy"
    widths = {1: 6, 2: 26, 3: 38, 4: 12, 5: 18, 8: 11, 29: 30}
    for i in range(1, len(cols) + 1):
        ws.column_dimensions[get_column_letter(i)].width = widths.get(i, 13)

    for title, key in (("Cash by month", "cash"), ("Revenue by month", "rev")):
        allm = set()
        for p in pkgs:
            allm.update(res[p["id"]][key].keys())
        if not allm:
            continue
        months = list(range(min(allm), max(allm) + 1))
        ws = wb.create_sheet(title)
        _head(ws, ["ID", "Customer", "Package", "Stage"] + [model.key_from_mi(m) for m in months] + ["Total"])
        for p in pkgs:
            r = res[p["id"]][key]
            if not r:
                continue
            vals = [(sum(r[m].values()) if key == "cash" else r[m]) if m in r else None for m in months]
            ws.append([p["id"], p.get("customer"), p.get("name"), p.get("stage")] + vals +
                      [sum(v for v in vals if v)])
        for row in ws.iter_rows(min_row=2, min_col=5):
            for cell in row:
                cell.number_format = MONEY
        ws.column_dimensions["B"].width = 26
        ws.column_dimensions["C"].width = 36
        ws.freeze_panes = "E2"

    wb.save(fh)
