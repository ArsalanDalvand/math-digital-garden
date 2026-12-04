-- umko_export.lua
-- Upgraded Pandoc Lua filter for UMKO v1.1/v1.2 Markdown -> XePersian LaTeX (`garden export-tex`).
-- Builds on md-latex's obsidian_filter.lua and adds full support for:
--   * All 12 lowercase math callouts + general callouts + foldable `-`/`+` markers (`[!proof]-`, `[!solution]-`, etc.)
--   * Internal wikilink/anchor references (`\hyperref[slug]{text}`)
--   * Bi-directional LTR wrapping (`\lr{...}`) for English tokens inside Persian prose

function Meta(m)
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

local function escape_latex_inline(text)
  return text
    :gsub("\\", "\\textbackslash{}")
    :gsub("([&%$#_%%{}])", "\\%1")
    :gsub("%^", "\\textasciicircum{}")
    :gsub("~", "\\textasciitilde{}")
end

-- 1. Resolve internal UMKO links: [Text](#umko-slug) or [Text](file.md)
function Link(el)
  if el.target:match("^#umko%-") then
    local label = el.target:sub(2)
    local link_text = pandoc.utils.stringify(el.content)
    if link_text and #link_text > 0 then
      return pandoc.RawInline("latex", "\\hyperref[" .. label .. "]{" .. escape_latex_inline(link_text) .. "}")
    else
      return pandoc.RawInline("latex", "\\autoref{" .. label .. "}")
    end
  elseif el.target:match("%.md$") or el.target:match("%.md#") then
    local label = clean_label_str(el.target)
    local link_text = pandoc.utils.stringify(el.content)
    if link_text and #link_text > 0 and link_text ~= label then
      return pandoc.RawInline("latex", "\\hyperref[" .. label .. "]{" .. escape_latex_inline(link_text) .. "}")
    else
      return pandoc.RawInline("latex", "\\autoref{" .. label .. "}")
    end
  end
  return el
end

-- 1b. LTR wrapping for fenced CodeBlock and inline Code inside XePersian RTL prose
function CodeBlock(el)
  return {
    pandoc.RawBlock("latex", "\\begin{latin}"),
    el,
    pandoc.RawBlock("latex", "\\end{latin}")
  }
end

function Code(el)
  return pandoc.RawInline("latex", "\\lr{\\texttt{" .. escape_latex_inline(el.text) .. "}}")
end

-- 2. Bi-directional LTR handling for English tokens inside Persian prose
function Inlines(inlines)
  local new_inlines = {}
  local english_buffer = {}

  local function is_english(text)
    if not text then return false end
    if text:match("^%[!%w+") or text:match("^%[!") then return false end
    if text:match("^%^[%w-]+$") then return false end
    return text:match("[a-zA-Z]") and not text:match("[\216-\219]")
  end

  local function flush_buffer()
    if #english_buffer > 0 then
      local text = ""
      for _, item in ipairs(english_buffer) do
        if item.t == "Str" then
          text = text .. item.text
        elseif item.t == "Space" or item.t == "SoftBreak" then
          text = text .. " "
        else
          text = text .. pandoc.utils.stringify(item)
        end
      end
      local trimmed = text:gsub("^%s+", ""):gsub("%s+$", "")
      if #trimmed > 0 then
        local lead = text:match("^(%s*)") or ""
        local trail = text:match("(%s*)$") or ""
        if #lead > 0 then table.insert(new_inlines, pandoc.Space()) end
        table.insert(new_inlines, pandoc.RawInline("latex", "\\lr{" .. escape_latex_inline(trimmed) .. "}"))
        if #trail > 0 then table.insert(new_inlines, pandoc.Space()) end
      end
      english_buffer = {}
    end
  end

  for _, el in ipairs(inlines) do
    local is_eng_node = false
    if el.t == "Str" and is_english(el.text) then
      is_eng_node = true
    elseif (el.t == "Space" or el.t == "SoftBreak") and #english_buffer > 0 then
      is_eng_node = true
    end

    if is_eng_node then
      table.insert(english_buffer, el)
    else
      flush_buffer()
      table.insert(new_inlines, el)
    end
  end

  flush_buffer()
  return new_inlines
end

-- 3. UMKO Callout Converter (supports all 12 lowercase math callouts + general callouts + foldable -/+)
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
  cite       = "quotebox"
}

local DEFAULT_TITLES = {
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
  quote      = "نقل‌قول"
}

-- 4. UMKO v2.0 Web-First Fenced Divs (converted from :::theorem, :::::proof, ::::step, :::warrant, etc.)
function Div(el)
  if el.classes:includes("umko-step") then
    if el.attributes["distractor"] == "true" then
      return {}
    end
    local title = el.attributes["title"] or ""
    local out = {}
    if #title > 0 then
      table.insert(out, pandoc.RawBlock("latex", "\\par\\medskip\\noindent\\textbf{" .. escape_latex_inline(title) .. "}\\par"))
    end
    for _, blk in ipairs(el.content) do
      table.insert(out, blk)
    end
    return out
  end

  if el.classes:includes("umko-box") then
    local dtype = (el.attributes["type"] or "info"):lower()
    local env = ENV_MAP[dtype] or "infobox"
    local title = el.attributes["title"] or ""
    if #title == 0 then
      title = DEFAULT_TITLES[dtype] or dtype
    end
    local label = el.attributes["label"] or ""
    local out = {}
    if #label > 0 then
      table.insert(out, pandoc.RawBlock("latex", "\\phantomsection\\label{" .. label .. "}"))
    end
    table.insert(out, pandoc.RawBlock("latex", "\\begin{" .. env .. "}{" .. escape_latex_inline(title) .. "}"))
    for _, blk in ipairs(el.content) do
      table.insert(out, blk)
    end
    table.insert(out, pandoc.RawBlock("latex", "\\end{" .. env .. "}"))
    return out
  end

  return el
end

function BlockQuote(el)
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
        title_tex = pandoc.write(pandoc.Pandoc({pandoc.Para(title_inlines)}), "latex")
        title_tex = title_tex:gsub("\n", " "):gsub("^%s+", ""):gsub("%s+$", "")
        title_tex = title_tex:gsub("\\%[", "$"):gsub("\\%]", "$")
      end
      if title_tex == "" or title_tex == callout_type then
        title_tex = DEFAULT_TITLES[key] or callout_type
      end

      local env = ENV_MAP[key] or "infobox"
      local new_content = {}
      table.insert(new_content, pandoc.RawBlock("latex", "\\begin{" .. env .. "}{" .. title_tex .. "}"))
      if #body_inlines > 0 then
        table.insert(new_content, pandoc.Para(body_inlines))
      end
      for i = 2, #el.content do
        table.insert(new_content, el.content[i])
      end
      table.insert(new_content, pandoc.RawBlock("latex", "\\end{" .. env .. "}"))
      return new_content
    end
  end
  return el
end
