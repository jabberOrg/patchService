// Method directive (post-processing, custom code) on Ice.Lib.MetaFX.GetApp.
// Directive name: PatchServiceInject.
//
// GENERATED from server/GetAppInject.template.cs and bootstrap.js by
// tools/build-inject.js. Edit those, not GetAppInject.cs.
//
// When an app definition is on its way to a browser, this decides whether the
// app is in scope and, if so, puts the patchService bootstrap in front of the
// app's window onLoad actions. Everything is configured in User Defined
// Codes (company specific):
//
//   Every Long description is JSON (schemas in schema/). The older form,
//   key=value pairs separated by ";" or new lines with comma lists, is still
//   read.
//
//   Code type PSSCOPE - one code per scope rule (schema/psscope.schema.json):
//       { "app": ["Erp.UI.AbcCodeEntry"],   required. A trailing * is a prefix
//         "layer": ["MyLayer"],             optional. Empty = base app and every layer
//         "group": ["ADMIN", "ERP"],        optional. Security groups
//         "user": ["JSMITH"],               optional. User IDs. Both empty = every user
//         "patches": ["eventLogger.js"],    optional. Empty = the manifest's default set
//         "preview": true }                 optional. Also inject in App Studio Preview
//   A rule applies when app matches AND (layer is empty OR the app was asked
//   for with one of those layers) AND (group and user are both empty OR
//   the user is in one of those security groups OR is one of those users).
//   Every rule that applies contributes: the page
//   gets the default set if any applying rule has no patches list, plus every
//   file named by the others. No applying rule: nothing is injected.
//
//   Code type PSVER - one code per Kinetic UI version that has files on the
//   share (schema/psver.schema.json):
//       { "version": "15.0.78-hotfix.8", "core": "<sha256>", "loader": "<sha256>", "manifest": "<sha256>" }
//   (tools/release.js prints this line.) The browser only runs files for its
//   own UI version, and only if they match these hashes.
//
//   Code type PSCONFIG - settings (schema/psconfig.schema.json). A Long
//   description holds 300 characters at most, so settings may be spread over
//   several codes; all active ones are merged in code order. This directive
//   uses "vars", which it hands to the page as window.__patchServiceBoot.vars,
//   and "transport", "folder", "root" and "timeout", which say how the page
//   reads its files (see below; the built-in FileTransferSvc unless
//   "transport" is "efx"). The functions use "basePath".
//
// Inactive codes are ignored, so clearing "Active" is the off switch for a
// rule or a version. Disabling this directive turns everything off.
//
// App Studio loads apps through this same call (mode "AppStudio"), and what
// it loads can be saved back into a layer. So nothing is injected in that
// mode. The one exception is a Preview request (inPreviewMode) for a rule
// that says preview=true; that is for testing only, because tools that edit
// layers (epiDev, for one) read the app with a request that looks exactly
// like Preview and write back what they read. Leave preview off while layers
// of that app are being edited with such a tool.
//
// As a second line of defence, any copy of the bootstrap already present in
// the definition (one that did get saved into a layer) is removed from every
// response before anything else happens, in every mode.
//
// Inline profile (tools/build-inline.js). The release files can be part of
// this directive instead of user codes and files: then nothing else needs to
// be installed. In the standard build the three tables below are empty and
// everything above applies unchanged.
//   - inlinePins: per UI version, the hashes of core, loader and manifest.
//     When it has entries, PSVER user codes are not read.
//   - InlineScope: the scope rule that applies while no PSSCOPE user code is
//     active ("" = none, so nothing is injected without a rule).
//   - inlineFiles: the files of one UI version, by path. A page that lacks
//     them in its browser cache asks for them with one more GetApp call for
//     the same app and menu, with additionalContext.patchServiceRelease set to
//     its UI version; this directive then answers with the files in place of
//     the app's events (Events = [ { "patchServiceFiles": { path: text } } ]).
//     The page checks every file against the hashes, as for any transport.
//
// Any failure in here is swallowed: the app must load whatever happens.

const string Boot = @"__BOOT__";
const string InlineScope = @"__INLINE_SCOPE__";

var inlinePins = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
{
__INLINE_PINS__
};

Func<string, Dictionary<string, string>> inlineFiles = version =>
{
    var files = new Dictionary<string, string>();

__INLINE_FILES__
    return files;
};

try
{
    var props = request == null ? null : request.properties;
    var appId = request == null ? "" : (request.id ?? "");
    var response = result as Epicor.MetaFX.Core.Models.ViewMetadataResponse;
    var events = response == null ? null : response.Events as Newtonsoft.Json.Linq.JArray;

    var mode = props == null ? "" : (props.mode ?? "");
    var context = props == null ? null : props.additionalContext;
    var inPreview = context != null
        && context.ContainsKey("inPreviewMode")
        && string.Equals(Convert.ToString(context["inPreviewMode"]), "true", StringComparison.OrdinalIgnoreCase);
    var studio = string.Equals(mode, "AppStudio", StringComparison.OrdinalIgnoreCase);
    var release = context != null && context.ContainsKey("patchServiceRelease") ? Convert.ToString(context["patchServiceRelease"]) ?? "" : null;

    // The page's batch call for the files of one release (inline profile).
    // Nothing else is done in this call.
    if (release != null && events != null)
    {
        var files = new Newtonsoft.Json.Linq.JObject();

        foreach (var file in inlineFiles(release))
        {
            files[file.Key] = file.Value;
        }

        events.Clear();
        events.Add(new Newtonsoft.Json.Linq.JObject { { "id", "PatchService_Files" }, { "patchServiceFiles", files } });
    }

    if (events != null && release == null)
    {
        foreach (var item in events.OfType<Newtonsoft.Json.Linq.JObject>())
        {
            var saved = item["actions"] as Newtonsoft.Json.Linq.JArray;

            if (saved == null)
            {
                continue;
            }

            for (var index = saved.Count - 1; index >= 0; index--)
            {
                var savedAction = saved[index] as Newtonsoft.Json.Linq.JObject;
                var savedParam = savedAction == null ? null : savedAction["param"] as Newtonsoft.Json.Linq.JObject;
                var savedExpression = savedParam == null ? null : savedParam["expression"];

                if (savedExpression != null
                    && savedExpression.Type == Newtonsoft.Json.Linq.JTokenType.String
                    && ((string)savedExpression).Contains("__patchServiceBoot"))
                {
                    saved.RemoveAt(index);
                }
            }
        }
    }

    if (appId.Length > 0 && events != null && release == null && (!studio || inPreview))
    {
        var company = Session.CompanyID;
        var codes = Db.UDCodes
            .Where(c => c.Company == company && (c.CodeTypeID == "PSSCOPE" || c.CodeTypeID == "PSVER" || c.CodeTypeID == "PSCONFIG") && c.IsActive)
            .Select(c => new { c.CodeTypeID, c.CodeID, c.LongDesc })
            .ToList();

        // A Long description is a JSON object, or the older key=value pairs.
        // A code that cannot be read counts as empty, so it is ignored.
        Func<string, Newtonsoft.Json.Linq.JObject> parse = text =>
        {
            var trimmed = (text ?? "").Trim();
            var pairs = new Newtonsoft.Json.Linq.JObject();

            if (trimmed.StartsWith("{"))
            {
                try
                {
                    return Newtonsoft.Json.Linq.JObject.Parse(trimmed);
                }
                catch (Exception)
                {
                    return pairs;
                }
            }

            foreach (var part in trimmed.Split(new[] { '\n', '\r', ';' }, StringSplitOptions.RemoveEmptyEntries))
            {
                var at = part.IndexOf('=');

                if (at > 0)
                {
                    pairs[part.Substring(0, at).Trim()] = part.Substring(at + 1).Trim();
                }
            }

            return pairs;
        };

        // A value as text: "" when missing or not a simple value.
        Func<Newtonsoft.Json.Linq.JObject, string, string> value = (pairs, key) =>
        {
            var token = pairs.GetValue(key, StringComparison.OrdinalIgnoreCase);

            return token is Newtonsoft.Json.Linq.JValue && token.Type != Newtonsoft.Json.Linq.JTokenType.Null ? Convert.ToString(((Newtonsoft.Json.Linq.JValue)token).Value).Trim() : "";
        };

        // A value as a list: a JSON array, or a comma list in a string.
        Func<Newtonsoft.Json.Linq.JObject, string, string[]> list = (pairs, key) =>
        {
            var token = pairs.GetValue(key, StringComparison.OrdinalIgnoreCase);
            var items = token is Newtonsoft.Json.Linq.JArray
                ? token.Where(item => item is Newtonsoft.Json.Linq.JValue).Select(item => Convert.ToString(((Newtonsoft.Json.Linq.JValue)item).Value))
                : value(pairs, key).Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);

            return items.Select(item => (item ?? "").Trim()).Where(item => item.Length > 0).ToArray();
        };

        var layers = props == null || props.layers == null ? new string[0] : props.layers;
        string[] groups = null;
        var matched = false;
        var defaults = false;
        var include = new List<string>();

        // The active PSSCOPE rules; with none, the inline profile's own rule.
        var ruleTexts = codes.Where(c => c.CodeTypeID == "PSSCOPE").Select(c => c.LongDesc).ToList();

        if (ruleTexts.Count == 0 && InlineScope.Length > 0)
        {
            ruleTexts.Add(InlineScope);
        }

        foreach (var ruleText in ruleTexts)
        {
            var rule = parse(ruleText);
            var apps = list(rule, "app");

            if (studio && !string.Equals(value(rule, "preview"), "true", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            var appMatch = apps.Any(a => a.EndsWith("*")
                ? appId.StartsWith(a.Substring(0, a.Length - 1), StringComparison.OrdinalIgnoreCase)
                : string.Equals(a, appId, StringComparison.OrdinalIgnoreCase));

            if (!appMatch)
            {
                continue;
            }

            var ruleLayers = list(rule, "layer");

            if (ruleLayers.Length > 0 && !ruleLayers.Any(l => layers.Any(x => string.Equals(x, l, StringComparison.OrdinalIgnoreCase))))
            {
                continue;
            }

            var ruleGroups = list(rule, "group");
            var ruleUsers = list(rule, "user");

            if (ruleGroups.Length > 0 || ruleUsers.Length > 0)
            {
                var userId = Session.UserID;

                if (!ruleUsers.Any(u => string.Equals(u, userId, StringComparison.OrdinalIgnoreCase)))
                {
                    if (ruleGroups.Length == 0)
                    {
                        continue;
                    }

                    if (groups == null)
                    {
                        var groupList = Db.UserFile.Where(u => u.DcdUserID == userId).Select(u => u.GroupList).FirstOrDefault();

                        groups = (groupList ?? "").Split(new[] { '~' }, StringSplitOptions.RemoveEmptyEntries);
                    }

                    if (!ruleGroups.Any(g => groups.Any(x => string.Equals(x.Trim(), g, StringComparison.OrdinalIgnoreCase))))
                    {
                        continue;
                    }
                }
            }

            matched = true;

            var patches = list(rule, "patches");

            if (patches.Length == 0)
            {
                defaults = true;
            }

            include.AddRange(patches);
        }

        if (matched)
        {
            var versions = new Newtonsoft.Json.Linq.JObject();

            foreach (var pinned in inlinePins)
            {
                versions[pinned.Key] = new Newtonsoft.Json.Linq.JObject { { "c", pinned.Value[0] }, { "l", pinned.Value[1] }, { "m", pinned.Value[2] } };
            }

            foreach (var code in codes.Where(c => c.CodeTypeID == "PSVER" && inlinePins.Count == 0))
            {
                var pin = parse(code.LongDesc);

                if (value(pin, "version").Length > 0 && value(pin, "core").Length > 0 && value(pin, "loader").Length > 0 && value(pin, "manifest").Length > 0)
                {
                    versions[value(pin, "version")] = new Newtonsoft.Json.Linq.JObject
                    {
                        { "c", value(pin, "core").ToLowerInvariant() },
                        { "l", value(pin, "loader").ToLowerInvariant() },
                        { "m", value(pin, "manifest").ToLowerInvariant() }
                    };
                }
            }

            var config = new Newtonsoft.Json.Linq.JObject
            {
                { "v", versions },
                { "d", defaults },
                { "i", new Newtonsoft.Json.Linq.JArray(include.Distinct(StringComparer.OrdinalIgnoreCase).ToArray()) }
            };

            // Tenant settings for patches: "vars" of the PSCONFIG codes, merged
            // in code order (a Long description holds 300 characters at most).
            var settings = new Newtonsoft.Json.Linq.JObject();

            foreach (var code in codes.Where(c => c.CodeTypeID == "PSCONFIG").OrderBy(c => c.CodeID, StringComparer.OrdinalIgnoreCase))
            {
                settings.Merge(parse(code.LongDesc));
            }

            var vars = settings.GetValue("vars", StringComparison.OrdinalIgnoreCase) as Newtonsoft.Json.Linq.JObject;

            if (vars != null)
            {
                config["c"] = vars;
            }

            // Inline profile: the page asks this directive for the files of its
            // release (see above), with the same app and menu so that the
            // call passes the same security check as the page itself.
            if (inlinePins.Count > 0)
            {
                var menuId = context != null && context.ContainsKey("menuId") ? Convert.ToString(context["menuId"]) ?? "" : "";

                config["x"] = new Newtonsoft.Json.Linq.JObject { { "a", appId }, { "m", menuId } };
            }

            // A page reads its files with the built-in Ice.LIB.FileTransferSvc,
            // which needs nothing installed. "transport": "efx" makes it use the
            // function PatchService.GetFile (file share) instead. For the
            // built-in service, where from: "folder" (the service's folder number, 5 = Company
            // Data), "root" (folder under it; basePath if absent) and "timeout"
            // (ms without an answer that counts as a failure). A value that is
            // missing or out of range gets its default.
            else if (!string.Equals(value(settings, "transport"), "efx", StringComparison.OrdinalIgnoreCase))
            {
                int folder;
                int timeout;
                var root = value(settings, "root");

                if (root.Length == 0)
                {
                    root = value(settings, "basePath");
                }

                root = root.Replace('\\', '/').Trim('/');

                if (root.Length == 0 || root.Contains("..") || root.Contains(":"))
                {
                    root = "kineticExtension/patchService";
                }

                if (!int.TryParse(value(settings, "folder"), out folder) || folder < 0 || folder > 9)
                {
                    folder = 5;
                }

                if (!int.TryParse(value(settings, "timeout"), out timeout) || timeout < 1000 || timeout > 120000)
                {
                    timeout = 20000;
                }

                config["f"] = new Newtonsoft.Json.Linq.JObject { { "d", folder }, { "r", root }, { "w", timeout } };
            }

            // Non-ASCII characters are escaped: the page decodes this with atob().
            var json = Newtonsoft.Json.JsonConvert.SerializeObject(config, new Newtonsoft.Json.JsonSerializerSettings { StringEscapeHandling = Newtonsoft.Json.StringEscapeHandling.EscapeNonAscii });
            var encoded = Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(json));
            var expression = "#_" + Boot.Replace("__CONFIG__", encoded) + "_#";

            Func<Newtonsoft.Json.Linq.JObject> action = () => new Newtonsoft.Json.Linq.JObject
            {
                { "type", "condition" },
                { "param", new Newtonsoft.Json.Linq.JObject
                    {
                        { "expression", expression },
                        { "onSuccess", new Newtonsoft.Json.Linq.JArray() },
                        { "onFailure", new Newtonsoft.Json.Linq.JArray() }
                    }
                }
            };

            var injected = 0;

            foreach (var item in events.OfType<Newtonsoft.Json.Linq.JObject>())
            {
                var trigger = item["trigger"] as Newtonsoft.Json.Linq.JObject;

                if (trigger == null
                    || !string.Equals((string)trigger["type"], "Window", StringComparison.OrdinalIgnoreCase)
                    || !string.Equals((string)trigger["hook"], "onLoad", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                var actions = item["actions"] as Newtonsoft.Json.Linq.JArray;

                if (actions == null)
                {
                    actions = new Newtonsoft.Json.Linq.JArray();
                    item["actions"] = actions;
                }

                actions.Insert(0, action());
                injected++;
            }

            // An app with no window onLoad event gets one of its own.
            if (injected == 0)
            {
                events.Add(new Newtonsoft.Json.Linq.JObject
                {
                    { "id", "PatchService_OnLoad" },
                    { "trigger", new Newtonsoft.Json.Linq.JObject { { "type", "Window" }, { "hook", "onLoad" } } },
                    { "actions", new Newtonsoft.Json.Linq.JArray { action() } }
                });
            }
        }
    }
}
catch (Exception)
{
}
