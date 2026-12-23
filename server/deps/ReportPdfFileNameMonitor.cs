// Directive: ReportPdfFileNameMonitor (any group)
// Method:    Ice.BO.SysMonitor.GetMonitorDataKeepIdleTime, post-processing, one Custom Code step

// Meaningful PDF file name for report previews (browser client).
// The browser takes its report row from this call, so the wanted name is put in RptDescription here.
// Only the returned copy is changed; nothing is saved to SysRptLst.
// One line per report: ReportID -> { file name prefix, key parameter name(s) }.
//   Several parameter names separated by | are tried in order. A list value (a~b~c) becomes "a_and_2_more".
//   An empty parameter name means the report has no key: the name is the prefix and today's date.
var reportNames = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
{
    { "POForm",          new[] { "PO",                "PONum" } },
    { "QuotForm",        new[] { "Quote",             "QuoteNum" } },
    { "QuoteWS",         new[] { "QuoteWorksheet",    "QuoteNum" } },
    { "ARForm",          new[] { "Invoice",           "InvoiceNum" } },
    { "PBGInvcRpt",      new[] { "ProjectInvoice",    "InvoiceNum" } },
    { "RFQ",             new[] { "RFQ",               "RFQNum" } },
    { "OrderAck",        new[] { "SOAck",             "OrderNum" } },
    { "JobTrav",         new[] { "JobTraveler",       "Jobs" } },
    { "ProdDtl",         new[] { "JobProdDetail",     "JobList" } },
    { "PackSlip",        new[] { "PackSlip",          "PackNum|PackNumList" } },
    { "RMAForm",         new[] { "RMA",               "RMANum" } },
    { "APDebitMemoForm", new[] { "DebitMemo",         "InvoiceNum" } },
    { "InvWIP",          new[] { "WIPReconciliation", "" } }
};

try
{
    if (result != null && result.SysRptLst != null)
    {
        foreach (var rptRow in result.SysRptLst.Where(x => x.SysTaskNum > 0 && !string.IsNullOrEmpty(x.AutoAction) && x.AutoAction.EndsWith("PREVIEW", StringComparison.OrdinalIgnoreCase)))
        {
            long sysTaskNum = rptRow.SysTaskNum;
            string reportID = Db.SysTaskParam.Where(p => p.SysTaskNum == sysTaskNum && p.ParamName == "ReportID").Select(p => p.ParamCharacter).FirstOrDefault();
            if (string.IsNullOrEmpty(reportID) || !reportNames.ContainsKey(reportID)) continue;

            string prefix = reportNames[reportID][0];
            string keyValue = "";

            if (reportNames[reportID][1] == "")
            {
                keyValue = DateTime.Today.ToString("yyyy-MM-dd");
            }
            else
            {
                foreach (string keyParam in reportNames[reportID][1].Split('|'))
                {
                    var key = Db.SysTaskParam.Where(p => p.SysTaskNum == sysTaskNum && p.ParamName == keyParam).Select(p => new { p.ParamCharacter, p.ParamInteger }).FirstOrDefault();
                    if (key == null) continue;

                    keyValue = !string.IsNullOrEmpty(key.ParamCharacter) ? key.ParamCharacter : (key.ParamInteger != 0 ? key.ParamInteger.ToString() : "");
                    if (keyValue != "") break;
                }
            }

            var values = keyValue.Split(new[] { '~', ',' }, StringSplitOptions.RemoveEmptyEntries).Select(v => v.Trim()).Where(v => v != "").ToArray();
            if (values.Length == 0) continue;

            string name = prefix + "_" + values[0];
            foreach (char c in System.IO.Path.GetInvalidFileNameChars()) name = name.Replace(c, '-');
            if (name.Length > 38) name = name.Substring(0, 38);
            if (values.Length > 1) name += "_and_" + (values.Length - 1) + "_more";
            if (rptRow.RptDescription != name) rptRow.RptDescription = name;
        }
    }
}
catch (Exception)
{
    // Never block the report monitor over a file name.
}
