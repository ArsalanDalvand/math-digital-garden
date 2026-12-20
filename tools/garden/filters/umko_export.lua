-- umko_export.lua
-- Publication-grade Pandoc Lua filter for UMKO v1.x/v2.0 Markdown -> XeLaTeX (`garden export-tex`).
-- Supports full bilingual mode (`-M lang=fa` / `-M lang=en` and `-M site_url=...`):
--   * Native LTR English (no `\lr{}` or `\begin{latin}` wrappers, English box titles)
--   * Proper RTL Persian BiDi: wraps Latin tokens AND dotted numbers (`۱.۱۹`, `2.38–2.39`)
--     in `\lr{...}`, wraps `\text{Latin}` inside math in `\text{\lr{...}}`, and prevents
--     LMMono glyph loss on Persian inline code (`\umkoperscode{...}`)
--   * Multiline-safe hyperref colors (`\textcolor{umkoLink}{\hyperref[...]{...}}`)
--   * Real math rendering inside `.umko-box` and `.umko-step` titles (zero escaped `\$`)
--   * Automatic conversion of tables inside boxes from `longtable` to `adjustbox` + `tabular`
--   * Scaled poster image embedding & clutter-free horizontal rules

local META_LANG = "fa"
local IS_EN = false
local SITE_URL = "https://atomathix.ir"
local IN_BOX_DEPTH = 0

local function handle_Meta(m)
  if m.lang then
    META_LANG = pandoc.utils.stringify(m.lang):lower()
    IS_EN = (META_LANG == "en")
  end
  if m.site_url then
    local su = pandoc.utils.stringify(m.site_url):gsub("/+$", "")
    if #su > 0 then SITE_URL = su end
  end
  m.tags = nil
  m.keywords = nil
  return m
end

local function hex_to_char(x)
  return string.char(tonumber(x, 16))
end

local function unescape_url(url)
  if not url then return "" end
  return url:gsub("%%(%x%x)", hex_to_char)
end

local function clean_label_str(str)
  if not str then return "" end
  local decoded = unescape_url(str)
  local target = decoded:gsub("^#", "")
  target = target:gsub("%.md$", "")
  target = target:gsub("%s+", "-")
  return target
end

local function has_persian(text)
  if not text then return false end
  -- UTF-8 Arabic/Persian block starts with 0xD8..0xDB (216..219)
  return text:match("[\216-\219]") ~= nil
end

local function escape_latex_inline(text)
  return (text
    :gsub("\\", "\\textbackslash{}")
    :gsub("([&%$#_{}])", "\\%1")
    :gsub("%^", "\\textasciicircum{}")
    :gsub("~", "\\textasciitilde{}"))
end

local function trim(s)
  return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

-- Strip surrounding ASCII and UTF-8 Persian/typographic punctuation from a token.
local function strip_outer_punct(text)
  local s = text or ""
  local changed = true
  while changed and #s > 0 do
    changed = false
    -- Leading single-byte ASCII punctuation
    local ns = s:gsub("^[%(%[%{<\"'`]+", "")
    if ns ~= s then s = ns; changed = true end
    -- Leading multi-byte UTF-8 punctuation: « (“ ” ‘ ’)
    for _, p in ipairs({ "«", "“", "”", "‘", "’" }) do
      if s:sub(1, #p) == p then s = s:sub(#p + 1); changed = true end
    end
    -- Trailing single-byte ASCII punctuation
    ns = s:gsub("[%)%]%}>\"'`.,;:%?!]+$", "")
    if ns ~= s then s = ns; changed = true end
    -- Trailing multi-byte UTF-8 punctuation: ، ؛ ؟ » “ ” ‘ ’
    for _, p in ipairs({ "،", "؛", "؟", "»", "“", "”", "‘", "’" }) do
      if #s >= #p and s:sub(-#p) == p then s = s:sub(1, -#p - 1); changed = true end
    end
  end
  return s
end

-- Check if a token should be wrapped in `\lr{...}` under Persian RTL mode.
local function is_ltr_token(text)
  if not text or #text == 0 then return false end
  if text:match("^%[!%w+") or text:match("^%[!") then return false end
  if text:match("^%^[%w-]+$") then return false end
  local core = strip_outer_punct(text)
  if #core == 0 then return false end
  -- Contains Latin letters and no Persian characters (after stripping outer Persian punct like `(A5)،`!)
  if core:match("[a-zA-Z]") and not has_persian(core) then
    return true
  end
  -- Dotted numeric references (Persian or ASCII digits), optionally prefixed with §/§§:
  -- e.g. ۱.۱۹, §۳.۳, §§۲.۱–۲.۳, ۲.۳۸–۲.۳۹, 3.3.63, 1.1-1.38
  -- Normalize UTF-8 en-dash/em-dash to ASCII `-` cleanly (never put UTF-8 bytes in `[...]`!).
  local norm = core:gsub("\226\128[\147\148]", "-")
  local sec_stripped = norm
  while sec_stripped:sub(1, 2) == "\194\167" do
    sec_stripped = sec_stripped:sub(3)
  end
  if sec_stripped:match("^%d+%.%d+[%.%d%-]*$") then
    return true
  end
  -- Persian digits are UTF-8 0xDB 0xB0..0xB9 (`\219[\176-\185]`)
  sec_stripped = sec_stripped:gsub("\219([\176-\185])", function(b)
    return tostring(string.byte(b) - 176)
  end)
  if sec_stripped:match("^%d+%.%d+[%.%d%-]*$") then
    return true
  end
  return false
end

-- Find embedded dotted numeric references (e.g. `۱.۲۰(ب)`, `۱.۲.۳(۱)`, `۲.۲۷(ب)`, `۲.۴–۲.۱۴`)
-- inside a mixed Persian token and emit `\lr{...}` around each dotted number while keeping Persian prose intact.
local function split_embedded_dotted_numbers(s)
  local parts = {}
  local pos = 1
  local n = #s
  local function is_pdigit_at(idx)
    return idx + 1 <= n and s:byte(idx) == 219 and s:byte(idx + 1) >= 176 and s:byte(idx + 1) <= 185
  end
  local function is_adigit_at(idx)
    local b = s:byte(idx)
    return b and b >= 48 and b <= 57
  end
  local function scan_digits(idx)
    local j = idx
    local count = 0
    while j <= n do
      if is_pdigit_at(j) then j = j + 2; count = count + 1
      elseif is_adigit_at(j) then j = j + 1; count = count + 1
      else break end
    end
    return j, count
  end
  local function scan_dotted(idx)
    local j, c1 = scan_digits(idx)
    if c1 == 0 or j > n or s:byte(j) ~= 46 then return nil end
    local has_dot = false
    while j <= n and s:byte(j) == 46 do
      local k, c2 = scan_digits(j + 1)
      if c2 == 0 then break end
      has_dot = true
      j = k
    end
    if not has_dot then return nil end
    -- Optional range `-D+.D+` or en-dash `–D+.D+`
    local dash_len = 0
    if j <= n and s:byte(j) == 45 then dash_len = 1
    elseif j + 2 <= n and s:byte(j) == 226 and s:byte(j + 1) == 128 and (s:byte(j + 2) == 147 or s:byte(j + 2) == 148) then dash_len = 3 end
    if dash_len > 0 then
      local k2 = scan_dotted(j + dash_len)
      if k2 then
        j = k2
      else
        local k3, c3 = scan_digits(j + dash_len)
        if c3 > 0 then j = k3 end
      end
    end
    return j
  end

  local chunk_start = 1
  while pos <= n do
    if is_pdigit_at(pos) or is_adigit_at(pos) then
      local stop = scan_dotted(pos)
      if stop then
        local start_pos = pos
        while start_pos - 2 >= chunk_start and s:byte(start_pos - 2) == 194 and s:byte(start_pos - 1) == 167 do
          start_pos = start_pos - 2
        end
        if start_pos > chunk_start then
          table.insert(parts, pandoc.Str(s:sub(chunk_start, start_pos - 1)))
        end
        local seg = s:sub(start_pos, stop - 1):gsub("\226\128\147", "--"):gsub("\226\128\148", "---")
        table.insert(parts, pandoc.RawInline("latex", "\\lr{" .. escape_latex_inline(seg) .. "}"))
        pos = stop
        chunk_start = stop
      else
        pos = pos + (is_pdigit_at(pos) and 2 or 1)
      end
    else
      pos = pos + 1
    end
  end
  if chunk_start == 1 then
    return nil
  end
  if chunk_start <= n then
    table.insert(parts, pandoc.Str(s:sub(chunk_start)))
  end
  return parts
end

-- Wrap LTR tokens inside a flat Inline list (used for both body text and titles/links).
local function wrap_ltr_inlines(inlines)
  if IS_EN then return inlines end

  local new_inlines = {}
  local ltr_buf = {}

  local function flush_buffer()
    if #ltr_buf == 0 then return end
    local text = ""
    for _, item in ipairs(ltr_buf) do
      if item.t == "Str" then
        text = text .. item.text
      elseif item.t == "Space" or item.t == "SoftBreak" then
        text = text .. " "
      else
        text = text .. pandoc.utils.stringify(item)
      end
    end
    local lead = text:match("^(%s*)") or ""
    local trail = text:match("(%s*)$") or ""
    local core = trim(text)
    -- Keep trailing Persian/common punctuation outside `\lr{...}` so BiDi order stays natural
    local open_p = ""
    local close_p = ""
    if core:match("^%(") and not core:match("%)") then
      open_p = "("
      core = core:sub(2)
    end
    while #core > 0 do
      local last_ch = core:sub(-1)
      if last_ch == "," or last_ch == "." or last_ch == ";" or last_ch == ":" or last_ch == "?" or last_ch == "!" then
        close_p = last_ch .. close_p
        core = core:sub(1, -2)
      elseif #core >= 2 and (core:sub(-2) == "،" or core:sub(-2) == "؛" or core:sub(-2) == "؟" or core:sub(-2) == "»") then
        close_p = core:sub(-2) .. close_p
        core = core:sub(1, -3)
      elseif last_ch == ")" and not core:match("%(") then
        close_p = ")" .. close_p
        core = core:sub(1, -2)
      else
        break
      end
    end
    if #lead > 0 then table.insert(new_inlines, pandoc.Space()) end
    if #open_p > 0 then table.insert(new_inlines, pandoc.Str(open_p)) end
    if #core > 0 then
      local safe_core = core:gsub("\226\128\147", "--"):gsub("\226\128\148", "---")
      table.insert(new_inlines, pandoc.RawInline("latex", "\\lr{" .. escape_latex_inline(safe_core) .. "}"))
    end
    if #close_p > 0 then table.insert(new_inlines, pandoc.Str(close_p)) end
    if #trail > 0 then table.insert(new_inlines, pandoc.Space()) end
    ltr_buf = {}
  end

  local function is_pure_punct_tail(s)
    return s == ")" or s == "," or s == "." or s == ";" or s == ":" or s == "،" or s == "؛" or s == "؟"
  end

  for _, el in ipairs(inlines) do
    local add_to_buf = false
    if el.t == "Str" and is_ltr_token(el.text) then
      -- Don't merge two independent Persian dotted numbers separated only by a space (e.g. `۱.۱ ۲.۲` stays safe)
      add_to_buf = true
    elseif (el.t == "Space" or el.t == "SoftBreak") and #ltr_buf > 0 then
      add_to_buf = true
    end

    if add_to_buf then
      table.insert(ltr_buf, el)
    else
      if #ltr_buf > 0 and el.t == "Str" and is_pure_punct_tail(el.text) then
        flush_buffer()
        table.insert(new_inlines, el)
      else
        flush_buffer()
        if el.t == "Str" then
          local split = split_embedded_dotted_numbers(el.text)
          if split then
            for _, sp in ipairs(split) do
              table.insert(new_inlines, sp)
            end
          else
            table.insert(new_inlines, el)
          end
        else
          table.insert(new_inlines, el)
        end
      end
    end
  end
  flush_buffer()
  return new_inlines
end

-- Wrap `\text{...}` containing pure Latin words inside math in `\text{\lr{...}}` for Persian mode.
local function fix_math_text_bidi(tex)
  if IS_EN then return tex end
  return (tex:gsub("\\text%s*{([^{}]+)}", function(inner)
    if inner:match("[a-zA-Z]") and not has_persian(inner) and not inner:match("\\lr") then
      return "\\text{\\lr{" .. inner .. "}}"
    end
    return "\\text{" .. inner .. "}"
  end))
end

-- Forward-declare render helper for inline markdown strings (titles, links).
local function render_inline_inlines_to_latex(inlines)
  local transformed = wrap_ltr_inlines(inlines)
  -- Convert Code and Math inlines cleanly
  local final = {}
  for _, el in ipairs(transformed) do
    if el.t == "Math" then
      local fixed = fix_math_text_bidi(el.text)
      table.insert(final, pandoc.Math(el.mathtype, fixed))
    elseif el.t == "Code" then
      if IS_EN then
        table.insert(final, pandoc.RawInline("latex", "\\texttt{" .. escape_latex_inline(el.text) .. "}"))
      elseif has_persian(el.text) then
        table.insert(final, pandoc.RawInline("latex", "\\umkoperscode{" .. escape_latex_inline(el.text) .. "}"))
      else
        table.insert(final, pandoc.RawInline("latex", "\\lr{\\texttt{" .. escape_latex_inline(el.text) .. "}}"))
      end
    else
      table.insert(final, el)
    end
  end
  local tex = pandoc.write(pandoc.Pandoc({ pandoc.Plain(final) }), "latex")
  tex = tex:gsub("\r?\n", " ")
  tex = trim(tex)
  tex = tex:gsub("\\%[", "$"):gsub("\\%]", "$")
  return tex
end

local function render_inline_md(md_str)
  if not md_str or #trim(md_str) == 0 then return "" end
  local safe = md_str
    :gsub("^(%s*%d+)([%.%)])(%s)", "%1\\%2%3")
    :gsub("^(%s*)([%-%*%+>])(%s)", "%1\\%2%3")
  local ok, doc = pcall(pandoc.read, safe, "markdown+tex_math_dollars")
  if not ok or not doc or #doc.blocks == 0 then
    return escape_latex_inline(md_str)
  end
  local inlines = pandoc.utils.blocks_to_inlines(doc.blocks)
  return render_inline_inlines_to_latex(inlines)
end

-- Allow clean line breaks after commas/semicolons in long inline math, skipping \text{...}/\mathrm{...}.
local function allow_inline_math_breaks(s)
  local out = {}
  local i = 1
  local n = #s
  while i <= n do
    local cmd_s, cmd_e = s:find("\\text%s*{", i)
    local rm_s, rm_e = s:find("\\mathrm%s*{", i)
    local next_s, next_e
    if cmd_s and (not rm_s or cmd_s < rm_s) then
      next_s, next_e = cmd_s, cmd_e
    elseif rm_s then
      next_s, next_e = rm_s, rm_e
    end
    if not next_s then
      local tail = s:sub(i)
      tail = tail:gsub(",\\%s+", ",\\ \\allowbreak ")
      tail = tail:gsub(",%s+", ",\\allowbreak "):gsub(";%s+", ";\\allowbreak ")
      tail = tail:gsub("\\right%)%s*\\left%(", "\\right)\\allowbreak\\left(")
      table.insert(out, tail)
      break
    end
    if next_s > i then
      local seg = s:sub(i, next_s - 1)
      seg = seg:gsub(",\\%s+", ",\\ \\allowbreak ")
      seg = seg:gsub(",%s+", ",\\allowbreak "):gsub(";%s+", ";\\allowbreak ")
      seg = seg:gsub("\\right%)%s*\\left%(", "\\right)\\allowbreak\\left(")
      table.insert(out, seg)
    end
    -- Copy balanced {...} verbatim without inserting \allowbreak inside text
    local depth = 1
    local j = next_e + 1
    while j <= n and depth > 0 do
      local ch = s:sub(j, j)
      if ch == "\\" then
        j = j + 2
      else
        if ch == "{" then
          depth = depth + 1
        elseif ch == "}" then
          depth = depth - 1
        end
        j = j + 1
      end
    end
    table.insert(out, s:sub(next_s, j - 1))
    i = j
  end
  return table.concat(out)
end

-- 1. Math BiDi fix inside Persian documents + break hints for long inline math
local function handle_Math(el)
  local fixed = IS_EN and el.text or fix_math_text_bidi(el.text)
  if el.mathtype == "InlineMath" and #el.text > 38 then
    fixed = allow_inline_math_breaks(fixed)
  end
  if fixed ~= el.text then
    return pandoc.Math(el.mathtype, fixed)
  end
  return el
end

-- 2. Resolve internal UMKO links, external URLs, and relative site URLs safely
local function format_colored_link(cmd, target, link_tex, is_url)
  if IS_EN then
    local color = is_url and "umkoUrl" or "umkoLink"
    return pandoc.RawInline("latex", "\\textcolor{" .. color .. "}{\\" .. cmd .. "{" .. target .. "}{" .. link_tex .. "}}")
  end
  local style = is_url and "\\umkourlstyle" or "\\umkolinkstyle"
  return pandoc.RawInline("latex", "\\" .. cmd .. "{" .. target .. "}{{" .. style .. " " .. link_tex .. "}}")
end

local function handle_Link(el)
  local inner_plain = pandoc.utils.stringify(el.content)
  local link_tex = (#el.content > 0) and render_inline_inlines_to_latex(el.content) or ""

  if el.target:match("^#umko%-") then
    local label = el.target:sub(2)
    if #inner_plain > 0 then
      if IS_EN then
        return pandoc.RawInline("latex", "\\textcolor{umkoLink}{\\hyperref[" .. label .. "]{" .. link_tex .. "}}")
      end
      return pandoc.RawInline("latex", "\\hyperref[" .. label .. "]{{\\umkolinkstyle " .. link_tex .. "}}")
    else
      return pandoc.RawInline("latex", "\\autoref{" .. label .. "}")
    end
  elseif el.target:match("%.md$") or el.target:match("%.md#") then
    local label = clean_label_str(el.target)
    if #inner_plain > 0 and inner_plain ~= label then
      if IS_EN then
        return pandoc.RawInline("latex", "\\textcolor{umkoLink}{\\hyperref[" .. label .. "]{" .. link_tex .. "}}")
      end
      return pandoc.RawInline("latex", "\\hyperref[" .. label .. "]{{\\umkolinkstyle " .. link_tex .. "}}")
    else
      return pandoc.RawInline("latex", "\\autoref{" .. label .. "}")
    end
  elseif el.target:match("^/[a-zA-Z0-9_-]") then
    -- Convert relative site paths like `/downloads/...` or `/notes/...` to absolute URLs
    local full_url = SITE_URL .. el.target
    return format_colored_link("href", full_url, link_tex, true)
  elseif el.target:match("^https?://") then
    if not IS_EN and inner_plain == el.target then
      link_tex = "\\lr{\\nolinkurl{" .. el.target .. "}}"
    end
    return format_colored_link("href", el.target, link_tex, true)
  end
  return el
end

-- 3. Remove cluttering Markdown horizontal rules (`---`) in book PDF layout
local function handle_HorizontalRule()
  return {}
end

-- 4. Code blocks and inline code (styled box, LTR-safe, glyph-safe for Persian inline code)
local function handle_CodeBlock(el)
  if IS_EN then
    return {
      pandoc.RawBlock("latex", "\\begin{umkocodebox}"),
      el,
      pandoc.RawBlock("latex", "\\end{umkocodebox}"),
    }
  end
  return {
    pandoc.RawBlock("latex", "\\begin{umkocodebox}\\begin{latin}"),
    el,
    pandoc.RawBlock("latex", "\\end{latin}\\end{umkocodebox}"),
  }
end

local function handle_Code(el)
  if IS_EN then
    return pandoc.RawInline("latex", "\\texttt{" .. escape_latex_inline(el.text) .. "}")
  end
  if has_persian(el.text) then
    return pandoc.RawInline("latex", "\\umkoperscode{" .. escape_latex_inline(el.text) .. "}")
  end
  return pandoc.RawInline("latex", "\\lr{\\texttt{" .. escape_latex_inline(el.text) .. "}}")
end

-- 5. Scale images cleanly to never overflow page/box bounds
local function handle_Image(el)
  local src = el.src or ""
  return pandoc.RawInline(
    "latex",
    "\\includegraphics[width=0.94\\linewidth,height=0.40\\textheight,keepaspectratio]{" .. src .. "}"
  )
end

-- 6. Bi-directional LTR handling for inline sequences inside Persian prose
local function handle_Inlines(inlines)
  if IS_EN then return inlines end
  return wrap_ltr_inlines(inlines)
end

-- 7. Unified RTL/LTR-aware styled table builder (short `tabular` vs smart-width `longtable`).
local function utf8_len(s)
  if not s then return 0 end
  local ok, len = pcall(utf8.len, s)
  if ok and len then return len end
  local _, count = s:gsub("[^\128-\191]", "")
  return count
end

local function visible_text_of_inlines(inlines)
  local parts = {}
  for _, el in ipairs(inlines or {}) do
    if el.t == "Str" then
      table.insert(parts, el.text)
    elseif el.t == "Space" or el.t == "SoftBreak" then
      table.insert(parts, " ")
    elseif el.t == "Math" then
      table.insert(parts, el.text)
    elseif el.t == "Code" then
      table.insert(parts, el.text)
    elseif el.t == "RawInline" and el.format == "latex" then
      local raw = el.text or ""
      -- Strip outer \hyperref[...]{{\umkolinkstyle ...}}, \href{...}{...}, \textcolor{...}{...}, \lr{...}
      local inner = raw:match("\\hyperref%[[^%]]*%]{(.*)}") or raw:match("\\href{[^}]*}{(.*)}") or raw:match("\\lr{(.*)}") or raw
      inner = inner:gsub("\\umkolinkstyle%s*", ""):gsub("\\umkourlstyle%s*", ""):gsub("\\textcolor{[^}]*}", "")
      inner = inner:gsub("\\lr{", ""):gsub("[{}]", "")
      table.insert(parts, inner)
    elseif el.content then
      table.insert(parts, visible_text_of_inlines(el.content))
    else
      table.insert(parts, pandoc.utils.stringify(el))
    end
  end
  return table.concat(parts, "")
end

local function visible_cell_text(cell)
  local parts = {}
  for _, blk in ipairs(cell.contents or {}) do
    if blk.content then
      table.insert(parts, visible_text_of_inlines(blk.content))
    else
      table.insert(parts, pandoc.utils.stringify(blk))
    end
  end
  return trim(table.concat(parts, " "))
end

local function measure_table_columns(tbl)
  local colspecs = tbl.colspecs or {}
  local ncols = #colspecs
  if ncols == 0 then return 0, {}, {}, {}, {} end

  local header_len = {}
  local max_len = {}
  local sum_len = {}
  local row_count = 0
  for c = 1, ncols do
    header_len[c] = 0
    max_len[c] = 0
    sum_len[c] = 0
  end

  local head_rows = (tbl.head and tbl.head.rows) or {}
  for _, row in ipairs(head_rows) do
    for c, cell in ipairs(row.cells or {}) do
      if c <= ncols then
        local txt = visible_cell_text(cell)
        local l = utf8_len(txt)
        if l > header_len[c] then header_len[c] = l end
      end
    end
  end

  for _, body in ipairs(tbl.bodies or {}) do
    for _, row in ipairs(body.body or {}) do
      row_count = row_count + 1
      for c, cell in ipairs(row.cells or {}) do
        if c <= ncols then
          local txt = visible_cell_text(cell)
          local l = utf8_len(txt)
          if l > max_len[c] then max_len[c] = l end
          sum_len[c] = sum_len[c] + l
        end
      end
    end
  end

  local avg_len = {}
  local is_tiny = {}
  for c = 1, ncols do
    avg_len[c] = (row_count > 0) and (sum_len[c] / row_count) or 0
    is_tiny[c] = (max_len[c] <= 8 and header_len[c] <= 12)
  end
  return row_count, header_len, max_len, avg_len, is_tiny
end

local function render_table_cell(cell)
  local parts = {}
  for _, blk in ipairs(cell.contents or {}) do
    if blk.content then
      table.insert(parts, render_inline_inlines_to_latex(blk.content))
    else
      local ok, s = pcall(pandoc.write, pandoc.Pandoc({ blk }), "latex")
      if ok and s then
        table.insert(parts, trim(s:gsub("\r?\n", " ")))
      end
    end
  end
  return table.concat(parts, " ")
end

local function table_to_tabular_latex(tbl)
  local colspecs = tbl.colspecs or {}
  local ncols = #colspecs
  if ncols == 0 then return tbl end

  local aligns = {}
  for _, colspec in ipairs(colspecs) do
    local a = colspec[1]
    if a == "AlignCenter" then
      table.insert(aligns, "c")
    elseif IS_EN then
      table.insert(aligns, (a == "AlignRight") and "r" or "l")
    else
      -- RTL Persian: default/left maps to flush-right `r`
      table.insert(aligns, (a == "AlignRight") and "l" or "r")
    end
  end

  local lines = {
    "{\\small\\begin{center}",
    "\\begin{adjustbox}{max width=\\linewidth}",
    "\\arrayrulecolor{umkoPrimary!60}",
    "\\begin{tabular}{" .. table.concat(aligns, "") .. "}",
    "\\toprule",
  }

  local head_rows = (tbl.head and tbl.head.rows) or {}
  for _, row in ipairs(head_rows) do
    local cells = {}
    for _, c in ipairs(row.cells or {}) do
      table.insert(cells, "\\textcolor{umkoPrimary}{\\textbf{" .. render_table_cell(c) .. "}}")
    end
    table.insert(lines, "\\rowcolor{umkoPrimary!10}" .. table.concat(cells, " & ") .. " \\\\")
  end
  if #head_rows > 0 then
    table.insert(lines, "\\midrule")
  end

  local ridx = 0
  for _, body in ipairs(tbl.bodies or {}) do
    for _, row in ipairs(body.body or {}) do
      ridx = ridx + 1
      local cells = {}
      for _, c in ipairs(row.cells or {}) do
        table.insert(cells, render_table_cell(c))
      end
      local prefix = (ridx % 2 == 0) and "\\rowcolor{umkoSlate!4}" or ""
      table.insert(lines, prefix .. table.concat(cells, " & ") .. " \\\\")
    end
  end

  table.insert(lines, "\\bottomrule")
  table.insert(lines, "\\end{tabular}")
  table.insert(lines, "\\end{adjustbox}")
  table.insert(lines, "\\end{center}}")
  return pandoc.RawBlock("latex", table.concat(lines, "\n"))
end

local function table_to_longtable_latex(tbl)
  local colspecs = tbl.colspecs or {}
  local ncols = #colspecs
  if ncols == 0 then return tbl end

  local _, header_len, max_len, avg_len, is_tiny = measure_table_columns(tbl)
  local raw_w = {}
  local total_raw = 0
  for c = 1, ncols do
    if is_tiny[c] then
      raw_w[c] = math.max(header_len[c], max_len[c], 3)
    else
      local eff = avg_len[c] * 0.65 + max_len[c] * 0.35
      raw_w[c] = math.max(header_len[c] * 0.85, eff ^ 0.82, 4)
    end
    total_raw = total_raw + raw_w[c]
  end

  -- Normalize and clamp column fractions cleanly
  local fracs = {}
  for c = 1, ncols do
    local f = raw_w[c] / total_raw
    local min_f = is_tiny[c] and 0.06 or 0.11
    local max_f = is_tiny[c] and 0.13 or 0.52
    if f < min_f then f = min_f end
    if f > max_f then f = max_f end
    fracs[c] = f
  end
  local fsum = 0
  for c = 1, ncols do fsum = fsum + fracs[c] end
  for c = 1, ncols do fracs[c] = fracs[c] * (0.98 / fsum) end

  local tabcolsep_pt = (ncols >= 6) and 4 or 6
  local font_cmd = (ncols >= 6) and "\\footnotesize" or "\\small"

  local spec_parts = {}
  for c = 1, ncols do
    local a = colspecs[c][1]
    local align_cmd
    if a == "AlignCenter" or (is_tiny[c] and max_len[c] <= 6) then
      align_cmd = "\\centering\\arraybackslash"
    elseif IS_EN then
      align_cmd = (a == "AlignRight") and "\\raggedleft\\arraybackslash" or "\\raggedright\\arraybackslash"
    else
      align_cmd = "\\raggedleft\\arraybackslash"
    end
    table.insert(spec_parts, ">{" .. align_cmd .. "}p{" .. string.format("%.4f", fracs[c]) .. "\\umkotblw}")
  end

  local head_rows = (tbl.head and tbl.head.rows) or {}
  local head_lines = {}
  for _, row in ipairs(head_rows) do
    local cells = {}
    for _, c in ipairs(row.cells or {}) do
      table.insert(cells, "\\textcolor{umkoPrimary}{\\textbf{" .. render_table_cell(c) .. "}}")
    end
    table.insert(head_lines, "\\rowcolor{umkoPrimary!10}" .. table.concat(cells, " & ") .. " \\\\")
  end

  local body_lines = {}
  local ridx = 0
  for _, body in ipairs(tbl.bodies or {}) do
    for _, row in ipairs(body.body or {}) do
      ridx = ridx + 1
      local cells = {}
      for _, c in ipairs(row.cells or {}) do
        table.insert(cells, render_table_cell(c))
      end
      local prefix = (ridx % 2 == 0) and "\\rowcolor{umkoSlate!4}" or ""
      table.insert(body_lines, prefix .. table.concat(cells, " & ") .. " \\\\")
    end
  end

  local pad_total = 2 * ncols
  local lines = {
    "{" .. font_cmd,
    "\\setlength{\\tabcolsep}{" .. tabcolsep_pt .. "pt}",
    "\\setlength{\\umkotblw}{\\dimexpr\\linewidth - " .. pad_total .. "\\tabcolsep\\relax}",
    "\\arrayrulecolor{umkoPrimary!65}",
    "\\begin{longtable}{" .. table.concat(spec_parts, "") .. "}",
    "\\toprule",
  }
  for _, hl in ipairs(head_lines) do table.insert(lines, hl) end
  if #head_lines > 0 then table.insert(lines, "\\midrule") end
  table.insert(lines, "\\endfirsthead")
  table.insert(lines, "\\arrayrulecolor{umkoPrimary!65}\\toprule")
  for _, hl in ipairs(head_lines) do table.insert(lines, hl) end
  if #head_lines > 0 then table.insert(lines, "\\midrule") end
  table.insert(lines, "\\endhead")
  table.insert(lines, "\\arrayrulecolor{umkoPrimary!35}\\midrule\\endfoot")
  table.insert(lines, "\\arrayrulecolor{umkoPrimary!65}\\bottomrule\\endlastfoot")
  for _, bl in ipairs(body_lines) do table.insert(lines, bl) end
  table.insert(lines, "\\end{longtable}")
  table.insert(lines, "}")
  return pandoc.RawBlock("latex", table.concat(lines, "\n"))
end

local function should_use_tabular(tbl)
  local body_rows, _, max_len = measure_table_columns(tbl)
  local sum_max = 0
  local peak_max = 0
  for _, l in ipairs(max_len) do
    sum_max = sum_max + l
    if l > peak_max then peak_max = l end
  end
  return body_rows <= 8 and sum_max <= 95 and peak_max <= 45
end

local function handle_Table(el)
  if IN_BOX_DEPTH > 0 or should_use_tabular(el) then
    return table_to_tabular_latex(el)
  end
  return table_to_longtable_latex(el)
end

local function sanitize_blocks_for_box(blocks)
  local out = {}
  for _, blk in ipairs(blocks) do
    if blk.t == "Table" then
      table.insert(out, table_to_tabular_latex(blk))
    else
      table.insert(out, blk)
    end
  end
  return out
end

-- 8. Environment map & localized default titles
local ENV_MAP = {
  definition = "definitionbox",
  axiom      = "axiombox",
  property   = "propertybox",
  theorem    = "theorembox",
  lemma      = "lemmabox",
  corollary  = "corollarybox",
  proof      = "proofbox",
  algorithm  = "algorithmbox",
  pitfall    = "pitfallbox",
  solution   = "solutionbox",
  answer     = "answerbox",
  remark     = "remarkbox",
  abstract   = "tldrbox",
  summary    = "tldrbox",
  tldr       = "tldrbox",
  note       = "notebox",
  seealso    = "notebox",
  info       = "infobox",
  todo       = "infobox",
  tip        = "tipbox",
  hint       = "hintbox",
  important  = "tipbox",
  success    = "successbox",
  check      = "successbox",
  done       = "successbox",
  question   = "questionbox",
  help       = "questionbox",
  faq        = "questionbox",
  warning    = "warningbox",
  caution    = "warningbox",
  attention  = "warningbox",
  failure    = "dangerbox",
  fail       = "dangerbox",
  missing    = "dangerbox",
  danger     = "dangerbox",
  error      = "dangerbox",
  bug        = "dangerbox",
  example    = "examplebox",
  quote      = "quotebox",
  cite       = "quotebox",
}

local FA_DEFAULT_TITLES = {
  definition = "تعریف",
  axiom      = "اصل موضوعه",
  property   = "ویژگی",
  theorem    = "قضیه",
  lemma      = "لم",
  corollary  = "نتیجه",
  proof      = "برهان",
  algorithm  = "الگوریتم",
  pitfall    = "دام آموزشی",
  solution   = "راه‌حل",
  answer     = "پاسخ",
  remark     = "تذکر",
  abstract   = "چکیده و شهود",
  summary    = "خلاصه",
  tldr       = "خلاصه سریع",
  note       = "نکته",
  info       = "اطلاعات",
  tip        = "شگرد و نکته",
  hint       = "راهنمایی",
  success    = "جمع‌بندی",
  question   = "صورت مسئله",
  warning    = "هشدار",
  failure    = "مثال نقض / شکست",
  danger     = "خطای مهلک",
  example    = "مثال",
  quote      = "نقل‌قول",
}

local EN_DEFAULT_TITLES = {
  definition = "Definition",
  axiom      = "Axiom",
  property   = "Property",
  theorem    = "Theorem",
  lemma      = "Lemma",
  corollary  = "Corollary",
  proof      = "Proof",
  algorithm  = "Algorithm",
  pitfall    = "Common Pitfall",
  solution   = "Solution",
  answer     = "Answer",
  remark     = "Remark",
  abstract   = "Overview & Intuition",
  summary    = "Summary",
  tldr       = "TL;DR",
  note       = "Note",
  info       = "Information",
  tip        = "Tip",
  hint       = "Hint",
  success    = "Key Takeaway",
  question   = "Problem",
  warning    = "Warning",
  failure    = "Counterexample",
  danger     = "Critical Pitfall",
  example    = "Example",
  quote      = "Quote",
}

local function default_title_for(key)
  if IS_EN then
    return EN_DEFAULT_TITLES[key] or key
  end
  return FA_DEFAULT_TITLES[key] or key
end

-- 9. UMKO v2.0 Web-First Fenced Divs (:::theorem, :::::proof, ::::step, :::warrant, ...)
local function handle_Div(el)
  if el.classes:includes("umko-step") then
    if el.attributes["distractor"] == "true" then
      return {}
    end
    local raw_title = el.attributes["title"] or ""
    local out = {}
    if #raw_title > 0 then
      local title_tex = render_inline_md(raw_title)
      local marker = IS_EN and "\\triangleright" or "\\triangleleft"
      table.insert(
        out,
        pandoc.RawBlock(
          "latex",
          "\\par\\medskip\\noindent\\textcolor{umkoAccent}{$" .. marker .. "$}~\\textcolor{umkoPrimary}{\\textbf{" .. title_tex .. "}}\\par\\nopagebreak[4]\\smallskip"
        )
      )
    end
    local content = (IN_BOX_DEPTH > 0) and sanitize_blocks_for_box(el.content) or el.content
    for _, blk in ipairs(content) do
      table.insert(out, blk)
    end
    return out
  end

  if el.classes:includes("umko-lab") then
    local raw_title = el.attributes["title"] or (IS_EN and "Interactive Lab" or "آزمایشگاه تعاملی")
    local url = el.attributes["url"] or SITE_URL
    local poster = el.attributes["poster"] or ""
    local caption = el.attributes["caption"] or ""
    local title_tex = render_inline_md(raw_title)
    local cap_tex = #caption > 0 and render_inline_md(caption) or ""
    local parts = {
      "\\begin{visuallabbox}{" .. title_tex .. "}{" .. url .. "}",
    }
    local panels_raw = el.attributes["panels"] or ""
    local panel_labels_raw = el.attributes["panel_labels"] or ""
    local panel_paths = {}
    local panel_labels = {}
    if #panels_raw > 0 then
      for p_item in (panels_raw .. "|"):gmatch("([^|]*)|") do
        if #p_item > 0 then table.insert(panel_paths, p_item) end
      end
      for l_item in (panel_labels_raw .. "|"):gmatch("([^|]*)|") do
        table.insert(panel_labels, l_item)
      end
    end

    if #panel_paths >= 2 then
      local count = #panel_paths
      if count > 3 then count = 3 end
      local col_w = (count == 2) and "0.475\\linewidth" or "0.312\\linewidth"
      local fa_letters = { "(الف)", "(ب)", "(پ)" }
      local en_letters = { "(a)", "(b)", "(c)" }
      local strip = { "\\noindent" }
      for i = 1, count do
        local prefix = IS_EN and en_letters[i] or fa_letters[i]
        local raw_lbl = panel_labels[i] or ""
        local lbl_tex = (#raw_lbl > 0) and (prefix .. " " .. render_inline_md(raw_lbl)) or prefix
        table.insert(
          strip,
          "\\begin{minipage}[t]{" .. col_w .. "}\\centering"
            .. "\\setlength{\\fboxsep}{1.5pt}\\setlength{\\fboxrule}{0.35pt}"
            .. "\\fcolorbox{umkoSlate!24}{white}{\\includegraphics[width=0.98\\linewidth,height=0.32\\textheight,keepaspectratio]{" .. panel_paths[i] .. "}}\\\\[3pt]"
            .. "{\\scriptsize\\color{black!80} " .. lbl_tex .. "}\\end{minipage}"
        )
        if i < count then
          table.insert(strip, "\\hfill")
        end
      end
      table.insert(parts, table.concat(strip, "\n") .. "\\par\\vspace{5pt}")
    elseif #poster > 0 then
      local maxh = el.attributes["maxh"] or "0.45\\textheight"
      table.insert(
        parts,
        "{\\centering\\setlength{\\fboxsep}{2pt}\\setlength{\\fboxrule}{0.35pt}\\fcolorbox{umkoSlate!24}{white}{\\includegraphics[width=0.96\\linewidth,height=" .. maxh .. ",keepaspectratio]{" .. poster .. "}}\\par}\\vspace{5pt}"
      )
    end
    if #cap_tex > 0 then
      table.insert(parts, "{\\small\\color{black!85} " .. cap_tex .. "}\\par\\vspace{3pt}")
    end
    local color_list = {}
    local raw_colors = el.attributes["colors"] or ""
    if #raw_colors > 0 then
      local start_pos = 1
      while true do
        local comma = raw_colors:find(",", start_pos, true)
        if comma then
          table.insert(color_list, raw_colors:sub(start_pos, comma - 1))
          start_pos = comma + 1
        else
          table.insert(color_list, raw_colors:sub(start_pos))
          break
        end
      end
    end
    local legend_items = {}
    local item_idx = 0
    for _, blk in ipairs(el.content) do
      if blk.t == "BulletList" then
        for _, item in ipairs(blk.content) do
          local item_inlines = {}
          for _, sub in ipairs(item) do
            if sub.t == "Plain" or sub.t == "Para" then
              for _, inl in ipairs(sub.content) do
                table.insert(item_inlines, inl)
              end
            end
          end
          if #item_inlines > 0 then
            item_idx = item_idx + 1
            local hex = color_list[item_idx] or ""
            local rendered = pandoc.write(pandoc.Pandoc({ pandoc.Plain(item_inlines) }), "latex")
            rendered = rendered:gsub("%s+$", "")
            local swatch = hex:match("^[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]$")
              and ("\\textcolor[HTML]{" .. hex:upper() .. "}{$\\blacksquare$}~")
              or "$\\bullet$~"
            table.insert(legend_items, swatch .. rendered)
          end
        end
      end
    end
    if #legend_items > 0 then
      table.insert(parts, "\\vspace{2pt}\\begin{list}{}{\\setlength{\\leftmargin}{0.6em}\\setlength{\\rightmargin}{0.6em}\\setlength{\\topsep}{2pt}\\setlength{\\itemsep}{1.5pt}\\setlength{\\parsep}{0pt}}\\footnotesize")
      for _, li in ipairs(legend_items) do
        table.insert(parts, "\\item[] " .. li)
      end
      table.insert(parts, "\\end{list}")
    end
    table.insert(parts, "\\end{visuallabbox}")
    return { pandoc.RawBlock("latex", table.concat(parts, "\n")) }
  end

  if el.classes:includes("umko-box") then
    local dtype = (el.attributes["type"] or "info"):lower()
    local env = ENV_MAP[dtype] or "infobox"
    local raw_title = el.attributes["title"] or ""
    local title_tex = (#raw_title > 0) and render_inline_md(raw_title) or default_title_for(dtype)
    local label = el.attributes["label"] or ""
    local out = {}
    if #label > 0 then
      table.insert(out, pandoc.RawBlock("latex", "\\phantomsection\\label{" .. label .. "}"))
    end
    table.insert(out, pandoc.RawBlock("latex", "\\begin{" .. env .. "}{" .. title_tex .. "}"))
    IN_BOX_DEPTH = IN_BOX_DEPTH + 1
    local safe_blocks = sanitize_blocks_for_box(el.content)
    IN_BOX_DEPTH = IN_BOX_DEPTH - 1
    for _, blk in ipairs(safe_blocks) do
      table.insert(out, blk)
    end
    table.insert(out, pandoc.RawBlock("latex", "\\end{" .. env .. "}"))
    return out
  end

  return el
end

-- 10. Obsidian v1.x Callouts (> [!theorem] Title ...)
local function handle_BlockQuote(el)
  if #el.content > 0 and el.content[1].t == "Para" then
    local first_para = el.content[1]
    local plain = pandoc.utils.stringify(first_para)
    local callout_type = plain:match("^%[!([%w_-]+)%][%+%-]?")

    if callout_type then
      local nodes = first_para.content
      while #nodes > 0 do
        local node = nodes[1]
        local text = pandoc.utils.stringify(node)
        if text:find("]") then
          if node.t == "Str" then
            local _, stop = node.text:find("%][%+%-]?")
            if stop then
              node.text = node.text:sub(stop + 1)
            else
              local _, s2 = node.text:find("]")
              node.text = node.text:sub(s2 + 1)
            end
            if node.text == "" then table.remove(nodes, 1) end
          else
            table.remove(nodes, 1)
          end
          break
        else
          table.remove(nodes, 1)
        end
      end

      while #nodes > 0 and nodes[1].t == "Space" do
        table.remove(nodes, 1)
      end

      local title_inlines = {}
      local body_inlines = {}
      local found_break = false
      for _, node in ipairs(nodes) do
        if not found_break then
          if node.t == "SoftBreak" or node.t == "LineBreak" then
            found_break = true
          else
            table.insert(title_inlines, node)
          end
        else
          table.insert(body_inlines, node)
        end
      end

      while #body_inlines > 0 and (body_inlines[1].t == "Space" or body_inlines[1].t == "SoftBreak" or body_inlines[1].t == "LineBreak") do
        table.remove(body_inlines, 1)
      end

      local key = callout_type:lower()
      local title_tex = ""
      if #title_inlines > 0 then
        title_tex = render_inline_inlines_to_latex(title_inlines)
      end
      if title_tex == "" or title_tex == callout_type then
        title_tex = default_title_for(key)
      end

      local env = ENV_MAP[key] or "infobox"
      local inner = {}
      if #body_inlines > 0 then
        table.insert(inner, pandoc.Para(body_inlines))
      end
      for i = 2, #el.content do
        table.insert(inner, el.content[i])
      end
      local safe_inner = sanitize_blocks_for_box(inner)

      local new_content = {}
      table.insert(new_content, pandoc.RawBlock("latex", "\\begin{" .. env .. "}{" .. title_tex .. "}"))
      for _, blk in ipairs(safe_inner) do
        table.insert(new_content, blk)
      end
      table.insert(new_content, pandoc.RawBlock("latex", "\\end{" .. env .. "}"))
      return new_content
    end
  end
  return el
end


-- Run Meta FIRST so `IS_EN` and `SITE_URL` are populated before any block/inline handlers run!
return {
  { Meta = handle_Meta },
  {
    Math = handle_Math,
    Link = handle_Link,
    HorizontalRule = handle_HorizontalRule,
    CodeBlock = handle_CodeBlock,
    Code = handle_Code,
    Image = handle_Image,
    Table = handle_Table,
    Inlines = handle_Inlines,
    Div = handle_Div,
    BlockQuote = handle_BlockQuote,
  },
}
