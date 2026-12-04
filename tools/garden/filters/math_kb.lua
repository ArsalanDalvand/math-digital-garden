-- math_kb.lua
-- Pandoc Lua filter for `garden ingest-tex` (Report #1 Channel 1 0-token pipeline).
-- 1. Extracts deterministic \label / \ref / \eqref / \cite dependencies into JSON.
-- 2. Strips \label{...} inside Math nodes so KaTeX renders with zero errors.
-- 3. Unwraps stray XePersian \lr{...} / \rl{...} commands into clean prose.

local labels = {}
local refs = {}
local current_section = "root"

local function record_label(lbl, kind)
  if lbl and #lbl > 0 then
    table.insert(labels, { label = lbl, section = current_section, kind = kind })
  end
end

local function record_ref(target, ref_kind)
  if target and #target > 0 then
    table.insert(refs, {
      from_section = current_section,
      target_label = target,
      ref_kind = ref_kind,
      provenance = "deterministic_ref"
    })
  end
end

function Header(el)
  current_section = pandoc.utils.stringify(el.content)
  if el.identifier and #el.identifier > 0 then
    record_label(el.identifier, "header")
  end
  return el
end

function Div(el)
  if el.identifier and #el.identifier > 0 then
    record_label(el.identifier, (el.classes and el.classes[1]) or "div")
  end
  return el
end

function Math(el)
  local txt = el.text
  -- Record & strip \label{...} inside math environments for pure KaTeX compatibility
  for lbl in txt:gmatch("\\label%s*{([^}]+)}") do
    record_label(lbl, "equation")
  end
  txt = txt:gsub("\\label%s*{[^}]+}", "")

  -- Record \eqref / \ref / \cref inside math
  for target in txt:gmatch("\\eqref%s*{([^}]+)}") do
    record_ref(target, "eqref")
  end
  for target in txt:gmatch("\\ref%s*{([^}]+)}") do
    record_ref(target, "ref")
  end
  for target in txt:gmatch("\\[Cc]ref%s*{([^}]+)}") do
    record_ref(target, "cref")
  end
  el.text = txt
  return el
end

function RawInline(el)
  if el.format == "latex" or el.format == "tex" then
    local txt = el.text
    for lbl in txt:gmatch("\\label%s*{([^}]+)}") do
      record_label(lbl, "inline")
    end
    for target in txt:gmatch("\\eqref%s*{([^}]+)}") do
      record_ref(target, "eqref")
    end
    for target in txt:gmatch("\\ref%s*{([^}]+)}") do
      record_ref(target, "ref")
    end
    for target in txt:gmatch("\\[Cc]ref%s*{([^}]+)}") do
      record_ref(target, "cref")
    end
    for target in txt:gmatch("\\cite[a-zA-Z]*%s*{([^}]+)}") do
      record_ref(target, "cite")
    end
    -- Strip pure \label or \lr/\rl wrappers
    local inner = txt:match("^\\[lr]r%s*{(.*)}$")
    if inner then
      return pandoc.Str(inner)
    end
    if txt:match("^\\label%s*{[^}]+}$") then
      return {}
    end
  end
  return el
end

function Link(el)
  if el.attributes and el.attributes["reference-type"] then
    local target = (el.target or ""):gsub("^#", "")
    record_ref(target, el.attributes["reference-type"])
  end
  return el
end

function Cite(el)
  for _, c in ipairs(el.citations or {}) do
    record_ref(c.id, "cite")
  end
  return el
end

function Pandoc(doc)
  local out_path = os.getenv("GARDEN_DEP_GRAPH_OUT")
  if out_path and #out_path > 0 then
    local json_text = pandoc.json.encode({
      provenance = "deterministic_ref",
      labels = labels,
      references = refs
    })
    local f = io.open(out_path, "w")
    if f then
      f:write(json_text)
      f:close()
    end
  end
  return doc
end
