// Streaming SQL reader. Never executes downloaded SQL. No external packages.
using System.Diagnostics;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json;

if (args.Length != 3)
    throw new ArgumentException("Usage: LinkExtractor <props|pages|titles|targets|edges> <folder> <snapshot>");
var graph = new Extractor(Path.GetFullPath(args[1]), args[2]);
switch (args[0])
{
    case "props": graph.Props(); break;
    case "pages": graph.Pages(); break;
    case "titles": graph.Titles(); break;
    case "targets": graph.Targets(); break;
    case "edges": graph.Edges(); break;
    default: throw new ArgumentException("Unknown stage");
}

sealed class SqlRow
{
    static readonly UTF8Encoding StrictUtf8 = new(false, true);
    public string Line = "";
    public readonly int[] Starts = new int[32];
    public readonly int[] Ends = new int[32];
    public int Count;
    public ReadOnlySpan<char> Field(int index) => Line.AsSpan(Starts[index], Ends[index] - Starts[index]);
    public int Int(int index) => int.Parse(Field(index), CultureInfo.InvariantCulture);
    public long Long(int index) => long.Parse(Field(index), CultureInfo.InvariantCulture);
    public bool Is(int index, string sqlLiteral) => Field(index).SequenceEqual(sqlLiteral);
    public string Text(int index)
    {
        var value = Field(index);
        if (value.SequenceEqual("NULL")) throw new InvalidDataException("Unexpected NULL text");
        if (value.Length < 2 || value[0] != '\'' || value[^1] != '\'')
            throw new InvalidDataException("Expected SQL string");
        value = value[1..^1];
        if (value.IndexOfAny('\\', '\'') < 0) return DecodeUtf8(value.ToString());
        var text = new StringBuilder(value.Length);
        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            if (c == '\\')
            {
                if (++i == value.Length) throw new InvalidDataException("Incomplete SQL escape");
                text.Append(value[i] switch
                {
                    '0' => '\0', 'b' => '\b', 'n' => '\n', 'r' => '\r', 't' => '\t',
                    'Z' => '\x1a', '\\' => '\\', '\'' => '\'', '"' => '"',
                    // MySQL preserves these two pattern escapes in string literals.
                    '%' => '\\', '_' => '\\', _ => value[i]
                });
                if (value[i] is '%' or '_') text.Append(value[i]);
            }
            else if (c == '\'' && i + 1 < value.Length && value[i + 1] == '\'')
            { text.Append('\''); i++; }
            else text.Append(c);
        }
        return DecodeUtf8(text.ToString());
    }
    static string DecodeUtf8(string bytes)
    {
        foreach (char c in bytes)
            if (c >= 128) return StrictUtf8.GetString(Encoding.Latin1.GetBytes(bytes));
        return bytes;
    }
}

static class SqlDump
{
    public static long Scan(string path, string table, string[] columns, Action<SqlRow> visit)
    {
        using var compressed = File.OpenRead(path);
        using var gzip = new GZipStream(compressed, CompressionMode.Decompress);
        // SQL blobs can contain arbitrary bytes. Preserve bytes while parsing SQL;
        // decode only requested text fields as strict UTF-8 after unescaping.
        using var reader = new StreamReader(gzip, Encoding.Latin1, false, 1 << 20);
        var row = new SqlRow();
        bool inCreate = false, inInsert = false;
        var actualColumns = new List<string>();
        long count = 0;
        var timer = Stopwatch.StartNew();
        long lastMessage = 0;
        string? line;
        while ((line = reader.ReadLine()) != null)
        {
            if (line.StartsWith($"CREATE TABLE `{table}`")) { inCreate = true; continue; }
            if (inCreate)
            {
                var trim = line.TrimStart();
                if (trim.StartsWith('`')) actualColumns.Add(trim.Split('`')[1]);
                if (trim.StartsWith(')')) inCreate = false;
                continue;
            }
            int position = 0;
            if (line.StartsWith($"INSERT INTO `{table}` VALUES"))
            {
                if (!actualColumns.SequenceEqual(columns))
                    throw new InvalidDataException($"Unsupported {table} columns: {string.Join(',', actualColumns)}");
                inInsert = true;
                position = line.IndexOf("VALUES", StringComparison.Ordinal) + 6;
            }
            else if (!inInsert) continue;
            row.Line = line;
            while (position < line.Length)
            {
                char c = line[position];
                if (char.IsWhiteSpace(c) || c == ',') { position++; continue; }
                if (c == ';') { inInsert = false; break; }
                if (c != '(') throw new InvalidDataException($"Malformed {table} tuple at row {count}");
                row.Count = 0;
                int start = ++position;
                bool quoted = false, closed = false;
                for (; position < line.Length; position++)
                {
                    c = line[position];
                    if (quoted)
                    {
                        if (c == '\\') { position++; continue; }
                        if (c == '\'')
                        {
                            if (position + 1 < line.Length && line[position + 1] == '\'') position++;
                            else quoted = false;
                        }
                    }
                    else if (c == '\'') quoted = true;
                    else if (c is ',' or ')')
                    {
                        if (row.Count >= row.Starts.Length) throw new InvalidDataException("Too many SQL fields");
                        row.Starts[row.Count] = start;
                        row.Ends[row.Count++] = position;
                        start = position + 1;
                        if (c == ')') { position++; closed = true; break; }
                    }
                }
                if (!closed || row.Count != columns.Length)
                    throw new InvalidDataException($"Incomplete {table} tuple at row {count}");
                visit(row);
                count++;
                if ((count & 0xfffff) == 0 && timer.ElapsedMilliseconds - lastMessage > 15000)
                {
                    Console.WriteLine($"{table}: {count:N0} rows, compressed input {compressed.Position * 100.0 / compressed.Length:F1}%");
                    lastMessage = timer.ElapsedMilliseconds;
                }
            }
        }
        if (inInsert || actualColumns.Count == 0 || count == 0)
            throw new InvalidDataException($"Missing/incomplete {table} data");
        Console.WriteLine($"{table}: scanned {count:N0} rows in {timer.Elapsed.TotalSeconds:F1}s");
        return count;
    }
}

sealed class RedirectEntry
{
    public readonly string Target;
    public int Person; // 0 unknown, -2 on current path, -1 no dataset person, >0 person ID.
    public RedirectEntry(string target) { Target = target; }
}

sealed class Extractor
{
    readonly string folder, snapshot;
    static readonly string[] PageColumns = { "page_id", "page_namespace", "page_title", "page_is_redirect", "page_is_new", "page_random", "page_touched", "page_links_updated", "page_latest", "page_len", "page_content_model", "page_lang" };
    public Extractor(string folder, string snapshot) { this.folder = folder; this.snapshot = snapshot; }
    string P(string name) => Path.Combine(folder, name);
    string Dump(string table) => P($"enwiki-{snapshot}-{table}.sql.gz");
    BinaryWriter Binary(string name) => new(new FileStream(P(name + ".tmp"), FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20), Encoding.UTF8);
    StreamWriter Text(string name) => new(P(name + ".tmp"), false, new UTF8Encoding(false), 1 << 20);
    void Publish(string name) => File.Move(P(name + ".tmp"), P(name), true);
    void Stats(string stage, object value)
    {
        File.WriteAllText(P(stage + ".stats.json"), JsonSerializer.Serialize(value, new JsonSerializerOptions { WriteIndented = true }));
    }
    Dictionary<int, int> ReadPairs(string name)
    {
        var map = new Dictionary<int, int>();
        using var input = new BinaryReader(File.OpenRead(P(name)));
        while (input.BaseStream.Position < input.BaseStream.Length) map.Add(input.ReadInt32(), input.ReadInt32());
        return map;
    }
    Dictionary<string, int> ReadTitles()
    {
        var map = new Dictionary<string, int>(StringComparer.Ordinal);
        using var input = new BinaryReader(File.OpenRead(P("titles.bin")));
        while (input.BaseStream.Position < input.BaseStream.Length)
        {
            int person = input.ReadInt32();
            map.Add(input.ReadString(), person);
        }
        return map;
    }
    public void Props()
    {
        var people = new Dictionary<long, int>();
        foreach (string line in File.ReadLines(P("person-ids.tsv")))
        {
            int tab = line.IndexOf('\t');
            people.Add(long.Parse(line.AsSpan(0, tab)), int.Parse(line.AsSpan(tab + 1)));
        }
        long matched = 0;
        using (var output = Binary("props.bin"))
        {
            long scanned = SqlDump.Scan(Dump("page_props"), "page_props", new[] { "pp_page", "pp_propname", "pp_value", "pp_sortkey" }, row =>
            {
                if (!row.Is(1, "'wikibase_item'")) return;
                var value = row.Field(2);
                if (value.Length < 4 || value[0] != '\'' || value[1] != 'Q' || value[^1] != '\'')
                    throw new InvalidDataException("Unexpected Wikidata ID encoding");
                if (people.TryGetValue(long.Parse(value[2..^1]), out int person))
                { output.Write(row.Int(0)); output.Write(person); matched++; }
            });
            Stats("props", new { scanned, matched });
        }
        Publish("props.bin");
    }
    public void Pages()
    {
        var props = ReadPairs("props.bin");
        var people = new HashSet<int>();
        long matched = 0, redirects = 0;
        int previousPage = 0, maxSourcePageId = 0;
        using (var pages = Text("pages.tsv"))
        using (var aliases = Binary("redirect-titles.bin"))
        {
            long scanned = SqlDump.Scan(Dump("page"), "page", PageColumns, row =>
            {
                int page = row.Int(0);
                if (page <= previousPage) throw new InvalidDataException("Page dump must be ordered by page_id");
                previousPage = page;
                if (row.Int(1) != 0) return;
                if (row.Int(3) != 0)
                { aliases.Write(page); aliases.Write(row.Text(2)); redirects++; return; }
                if (!props.TryGetValue(page, out int person)) return;
                if (!people.Add(person)) throw new InvalidDataException($"Multiple canonical pages map to person {person}");
                string title = row.Text(2);
                if (title.IndexOfAny(new[] { '\t', '\n', '\r' }) >= 0) throw new InvalidDataException("Invalid control character in page title");
                pages.WriteLine($"{person}\t{page}\t{title}");
                maxSourcePageId = Math.Max(maxSourcePageId, page);
                matched++;
            });
            Stats("pages", new { scanned, matched, redirects, maxSourcePageId });
        }
        Publish("pages.tsv"); Publish("redirect-titles.bin");
    }
    public void Titles()
    {
        var canonical = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (string line in File.ReadLines(P("pages.tsv")))
        {
            var fields = line.Split('\t', 3);
            canonical.Add(fields[2], int.Parse(fields[0]));
        }
        var redirects = new Dictionary<string, RedirectEntry>(StringComparer.Ordinal);
        using var input = new BinaryReader(File.OpenRead(P("redirect-titles.bin")));
        int currentPage = -1, previous = 0;
        string currentTitle = "";
        void Advance()
        {
            if (input.BaseStream.Position >= input.BaseStream.Length) { currentPage = int.MaxValue; return; }
            currentPage = input.ReadInt32(); currentTitle = input.ReadString();
        }
        Advance();
        long scanned = SqlDump.Scan(Dump("redirect"), "redirect", new[] { "rd_from", "rd_namespace", "rd_title", "rd_interwiki", "rd_fragment" }, row =>
        {
            int page = row.Int(0);
            if (page <= previous) throw new InvalidDataException("Redirect dump must be ordered by rd_from");
            previous = page;
            while (currentPage < page) Advance();
            if (currentPage != page || row.Int(1) != 0 || !(row.Is(3, "''") || row.Is(3, "NULL"))) return;
            redirects.Add(currentTitle, new RedirectEntry(row.Text(2)));
        });
        long resolved = 0, unresolved = 0;
        var path = new List<RedirectEntry>();
        using (var output = Binary("titles.bin"))
        {
            foreach (var pair in canonical) { output.Write(pair.Value); output.Write(pair.Key); }
            foreach (var pair in redirects)
            {
                path.Clear();
                string title = pair.Key;
                int result;
                while (true)
                {
                    if (canonical.TryGetValue(title, out result)) break;
                    if (!redirects.TryGetValue(title, out var entry)) { result = -1; break; }
                    if (entry.Person != 0) { result = entry.Person > 0 ? entry.Person : -1; break; }
                    entry.Person = -2;
                    path.Add(entry);
                    title = entry.Target;
                }
                foreach (var entry in path) entry.Person = result;
                if (result > 0)
                { output.Write(result); output.Write(pair.Key); resolved++; }
                else unresolved++;
            }
        }
        Stats("titles", new { scanned, canonical = canonical.Count, aliasesToPeople = resolved, otherOrUnresolvedRedirects = unresolved });
        Publish("titles.bin");
    }
    public void Targets()
    {
        var titles = ReadTitles();
        long matched = 0, maxTargetId = 0;
        using (var output = Binary("targets.bin"))
        {
            long scanned = SqlDump.Scan(Dump("linktarget"), "linktarget", new[] { "lt_id", "lt_namespace", "lt_title" }, row =>
            {
                if (row.Int(1) != 0 || !titles.TryGetValue(row.Text(2), out int person)) return;
                long target = row.Long(0);
                output.Write(target); output.Write(person);
                matched++; maxTargetId = Math.Max(maxTargetId, target);
            });
            Stats("targets", new { scanned, matched, maxTargetId });
        }
        Publish("targets.bin");
    }
    public void Edges()
    {
        using var pageStats = JsonDocument.Parse(File.ReadAllText(P("pages.stats.json")));
        using var targetStats = JsonDocument.Parse(File.ReadAllText(P("targets.stats.json")));
        int maxPage = pageStats.RootElement.GetProperty("maxSourcePageId").GetInt32();
        long maxTarget = targetStats.RootElement.GetProperty("maxTargetId").GetInt64();
        if (maxTarget >= int.MaxValue) throw new InvalidDataException("Target IDs exceed dense-array limit; use a sparse index");
        var pages = new int[maxPage + 1];
        var targets = new int[maxTarget + 1];
        foreach (string line in File.ReadLines(P("pages.tsv")))
        {
            var fields = line.Split('\t', 3);
            pages[int.Parse(fields[1])] = int.Parse(fields[0]);
        }
        using (var input = new BinaryReader(File.OpenRead(P("targets.bin"))))
            while (input.BaseStream.Position < input.BaseStream.Length)
            {
                long target = input.ReadInt64(); int person = input.ReadInt32();
                if (targets[target] != 0) throw new InvalidDataException("Duplicate linktarget ID");
                targets[target] = person;
            }
        long sourceMatchedRows = 0, selfLinks = 0, retainedRows = 0;
        using (var output = Text("raw-edges.tsv"))
        {
            var buffer = new StringBuilder(4 << 20);
            long scanned = SqlDump.Scan(Dump("pagelinks"), "pagelinks", new[] { "pl_from", "pl_from_namespace", "pl_target_id" }, row =>
            {
                if (row.Int(1) != 0) return;
                int page = row.Int(0);
                if ((uint)page >= pages.Length || pages[page] == 0) return;
                sourceMatchedRows++;
                long target = row.Long(2);
                if ((ulong)target >= (ulong)targets.LongLength || targets[target] == 0) return;
                int source = pages[page], destination = targets[target];
                if (source == destination) { selfLinks++; return; }
                buffer.Append(source).Append('\t').Append(destination).Append('\n');
                retainedRows++;
                if (buffer.Length >= 4 << 20) { output.Write(buffer); buffer.Clear(); }
            });
            output.Write(buffer);
            Stats("edges", new { scanned, sourceMatchedRows, selfLinks, retainedRows });
        }
        Publish("raw-edges.tsv");
    }
}
