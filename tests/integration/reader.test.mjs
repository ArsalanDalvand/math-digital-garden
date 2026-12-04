import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { JSDOM } = await import(require.resolve('jsdom'));
const { App } = await import(require.resolve('astro/app'));
const server = new URL('../../frontend/dist/server/', import.meta.url);
const file = (await readdir(server)).find((name) => /^manifest_.*\.mjs$/.test(name));
assert.ok(file, 'Run pnpm build before pnpm test:reader');
const { manifest } = await import(new URL(file, server));
const { renderers } = await import(new URL('renderers.mjs', server));
Object.assign(manifest, {
  pageMap: new Map([
    ['src/pages/notes/[slug].astro', () => import(new URL('pages/notes/_slug_.astro.mjs', server))],
    ['src/pages/account.astro', () => import(new URL('pages/account.astro.mjs', server))],
    ['src/pages/workspace.astro', () => import(new URL('pages/workspace.astro.mjs', server))],
    ['src/pages/review.astro', () => import(new URL('pages/review.astro.mjs', server))],
    ['src/pages/api/[...path].ts', () => import(new URL('pages/api/_---path_.astro.mjs', server))],
    ['src/pages/api/preview.ts', () => import(new URL('pages/api/preview.astro.mjs', server))],
    ['src/pages/api/graph.json.ts', () => import(new URL('pages/api/graph.json.astro.mjs', server))],
    ['src/pages/api/link-index.json.ts', () => import(new URL('pages/api/link-index.json.astro.mjs', server))],
    ['src/pages/api/note-preview/[slug].ts', () => import(new URL('pages/api/note-preview/_slug_.astro.mjs', server))],
    ['src/pages/api/library-tree.ts', () => import(new URL('pages/api/library-tree.astro.mjs', server))],
    ['src/pages/search.astro', () => import(new URL('pages/search.astro.mjs', server))],
    ['src/pages/published/[id].astro', () => import(new URL('pages/published/_id_.astro.mjs', server))],
    ['src/pages/library/[id].astro', () => import(new URL('pages/library/_id_.astro.mjs', server))],
  ]),
  serverIslandMap: new Map(),
  renderers,
  actions: () => import(new URL('noop-entrypoint.mjs', server)),
  middleware: () => import(new URL('_noop-middleware.mjs', server)),
});
const app = new App(manifest);
const raw = await readFile(new URL('../fixtures/cantor.md', import.meta.url), 'utf8');
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('Database note renders through the built SSR route', async () => {
  globalThis.fetch = async (url) => {
    const sUrl = String(url);
    if (sUrl.endsWith('/api/catalogue/meta')) {
      return Response.json([{ slug: 'cantor', title: 'کانتور', current_hash: 'h-cantor' }]);
    }
    if (sUrl.includes('?')) return Response.json([{slug:'cantor', title:'کانتور', current_content:raw}]);
    assert.match(sUrl, /\/api\/notes\/cantor$/);
    return Response.json({ title: '</title><img onerror=alert(1)>', current_content: raw });
  };
  const response = await app.render(new Request('http://test/notes/cantor'));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /نسخهٔ رسمی/);
  assert.match(html, /katex-display/);
  assert.match(html, /<details/);
  assert.match(html, /dir="rtl"/);
  const dom = new JSDOM(html);
  assert.equal(dom.window.document.querySelectorAll('img[onerror]').length, 0);
  assert.match(html, /<title>&lt;\/title&gt;&lt;img onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<title><\/title>/);
});

test('Missing notes return a readable 404 page', async () => {
  globalThis.fetch = async () => new Response(null, { status: 404 });
  const response = await app.render(new Request('http://test/notes/missing'));
  assert.equal(response.status, 404);
  assert.match(await response.text(), /یادداشت پیدا نشد/);
});

test('Unavailable API returns a readable 503 without disclosing internal errors', async () => {
  globalThis.fetch = async () => { throw new Error('private connection details'); };
  const response = await app.render(new Request('http://test/notes/cantor'));
  assert.equal(response.status, 503);
  const html = await response.text();
  assert.match(html, /دریافت یادداشت موقتاً/);
  assert.doesNotMatch(html, /private connection details/);
});

test('Malformed API payload returns a readable 503', async () => {
  globalThis.fetch = async () => Response.json({ title: 123, current_content: null });
  const response = await app.render(new Request('http://test/notes/cantor'));
  assert.equal(response.status, 503);
});

test('Invalid slug is rejected without calling the API', async () => {
  globalThis.fetch = async () => { assert.fail('Invalid slug must not reach API'); };
  const response = await app.render(new Request('http://test/notes/bad%20slug'));
  assert.equal(response.status, 404);
});


test('SSR renders aliases, backlinks, tags, TOC and safe destination previews',async()=>{
  const source={slug:'one',title:'مبدأ',current_content:'---\ntags: [ریاضی]\n---\n## بخش اول\n[[مقصد|پیوند]]',book_slug:'math',chapter_slug:'sets'};
  const target={slug:'two',title:'مقصد',current_content:'## تعریف\n$x^2$ <script>alert(1)</script>',book_slug:'math',chapter_slug:'sets'};
  globalThis.fetch=async(url)=>Response.json(String(url).includes('?') ? [source,target] : source);
  const response=await app.render(new Request('http://test/notes/one'));
  assert.equal(response.status,200);
  const html=await response.text();
  assert.match(html,/href="\/notes\/two"/);
  assert.match(html,/پیش‌نمایش مقصد/);
  assert.match(html,/id="بخش-اول"/);
  assert.match(html,/class="note-outline"/);
  assert.match(html,/href="\/search"/);
  assert.match(html,/data-theme-toggle/);
  assert.doesNotMatch(html,/<script>alert/);
});

test('SSR publishes lightweight note HTML with on-demand graph and preview APIs',async()=>{
  const source={slug:'one',title:'مبدأ',current_content:'[[مقصد]]',current_hash:'h-one'};
  const target={slug:'two',title:'مقصد',current_content:'## تعریف\n$x^2$ <img src=x onerror=alert(1)>',current_hash:'h-two'};
  globalThis.fetch=async(url)=>{
    const s=String(url);
    if(s.endsWith('/api/catalogue/meta')) return Response.json([
      {slug:'one',title:'مبدأ',current_hash:'h-one',book_slug:'math',chapter_slug:'sets',relative_path:'math/sets/one.md'},
      {slug:'two',title:'مقصد',current_hash:'h-two',book_slug:'math',chapter_slug:'sets',relative_path:'math/sets/two.md'},
    ]);
    if(s.includes('?')) return Response.json([source,target]);
    if(s.endsWith('/api/notes/one')) return Response.json(source);
    return Response.json(target);
  };
  const response=await app.render(new Request('http://test/notes/one'));
  const html=await response.text();
  assert.equal(response.status,200);
  assert.match(html, /data-note-graph/);
  assert.match(html, /\/api\/graph\.json/);
  assert.doesNotMatch(html, /data-sitemap=/);
  assert.match(html, /data-note-preview="two"/);
  assert.doesNotMatch(html, /<template[^>]*data-preview-slug=/);
  assert.doesNotMatch(html, /data-note-link-index/);
  assert.doesNotMatch(html, /data-chat-form/);
  assert.match(html, /popover="auto"/);
  assert.match(html, /role="dialog"/);
  assert.doesNotMatch(html, /<img src=x onerror/);

  // GET /api/graph.json + ETag / 304
  const graphRes = await app.render(new Request('http://test/api/graph.json'));
  assert.equal(graphRes.status, 200);
  const graphEtag = graphRes.headers.get('etag');
  assert.ok(graphEtag);
  const graphData = await graphRes.json();
  assert.equal(graphData['notes/one'].title, 'مبدأ');
  assert.deepEqual(graphData['notes/one'].links, ['notes/two']);
  const graph304 = await app.render(new Request('http://test/api/graph.json', { headers: { 'If-None-Match': graphEtag } }));
  assert.equal(graph304.status, 304);

  // GET /api/note-preview/[slug] + ref + sanitization + 404
  const prevRes = await app.render(new Request('http://test/api/note-preview/two'));
  assert.equal(prevRes.status, 200);
  assert.ok(prevRes.headers.get('etag'));
  const prevJson = await prevRes.json();
  assert.equal(prevJson.slug, 'two');
  assert.match(prevJson.html, /katex/);
  assert.doesNotMatch(prevJson.html, /<img src=x onerror/);
  const prevRef = await app.render(new Request('http://test/api/note-preview/one?ref=two'));
  assert.equal(prevRef.status, 200);
  assert.match((await prevRef.json()).html, /href="\/notes\/two"/);
  assert.equal((await app.render(new Request('http://test/api/note-preview/missing'))).status, 404);
  assert.equal((await app.render(new Request('http://test/api/note-preview/bad%20slug'))).status, 404);

  // GET /api/link-index.json + ETag / 304
  const linkRes = await app.render(new Request('http://test/api/link-index.json'));
  assert.equal(linkRes.status, 200);
  const linkEtag = linkRes.headers.get('etag');
  assert.ok(linkEtag);
  const links = await linkRes.json();
  assert.equal(links.length, 2);
  assert.equal((await app.render(new Request('http://test/api/link-index.json', { headers: { 'If-None-Match': linkEtag } }))).status, 304);
});

test('GET /api/library-tree uses lightweight metadata without fetching note bodies and supports ETag/304', async () => {
  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    const s = String(url);
    fetchedUrls.push(s);
    if (s.endsWith('/api/catalogue/meta')) {
      return Response.json(
        [{ slug: 'alg-1', title: 'گروه', book_slug: 'alg', chapter_slug: 'ch1', relative_path: 'alg/ch1/group.md', current_hash: 'h1' }],
        { headers: { ETag: 'W/"meta-1"' } }
      );
    }
    throw new Error(`Unexpected full-body fetch: ${s}`);
  };
  const res = await app.render(new Request('http://test/api/library-tree'));
  assert.equal(res.status, 200);
  const etag = res.headers.get('etag');
  assert.ok(etag);
  const tree = await res.json();
  assert.equal(tree[0].label, 'alg');
  assert.ok(fetchedUrls.every((u) => u.endsWith('/api/catalogue/meta')));
  const res304 = await app.render(new Request('http://test/api/library-tree', { headers: { 'If-None-Match': etag } }));
  assert.equal(res304.status, 304);
});


test('live search passes Persian query to API and filters frontmatter tags',async()=>{
  globalThis.fetch=async(url)=>{
    assert.equal(new URL(url).searchParams.get('q'),'مجموعه');
    return Response.json([
      {slug:'one',title:'مجموعه اول',current_content:'---\ntags: [مبانی]\n---\nمتن'},
      {slug:'two',title:'مجموعه دوم',current_content:'---\ntags: [پیشرفته]\n---\nمتن'},
    ]);
  };
  const response=await app.render(new Request('http://test/search?q='+encodeURIComponent('مجموعه')+'&tag='+encodeURIComponent('مبانی')));
  const html=await response.text();
  assert.equal(response.status,200);
  assert.match(html,/مجموعه اول/);
  assert.doesNotMatch(html,/مجموعه دوم/);
  assert.match(html,/۱ یادداشت/);
});

test('search empty, unavailable and invalid inputs have readable responses',async()=>{
  globalThis.fetch=async()=>Response.json([]);
  let response=await app.render(new Request('http://test/search?q=unknown'));
  assert.equal(response.status,200);
  assert.match(await response.text(),/یادداشتی پیدا نشد/);
  globalThis.fetch=async()=>new Response(null,{status:503});
  response=await app.render(new Request('http://test/search'));
  assert.equal(response.status,503);
  globalThis.fetch=async()=>assert.fail('Invalid query must not reach API');
  response=await app.render(new Request('http://test/search?q='+'x'.repeat(201)));
  assert.equal(response.status,400);
});


test('Account, workspace and review are available without exposing private SSR data',async()=>{
  for(const [path,title] of [['/account','حساب کاربری'],['/workspace','جزوه‌های من'],['/review','بازبینی']]){
    const response=await app.render(new Request('http://test'+path));
    assert.equal(response.status,200);
    assert.match(await response.text(),new RegExp(title));
  }
});

test('Reader exposes editor and formula input controls while AI tutor stays gated',async()=>{
  globalThis.fetch=async(url)=>Response.json(String(url).includes('?') ? [{slug:'cantor',title:'کانتور',current_content:raw}] : {slug:'cantor',title:'کانتور',current_content:raw});
  const response=await app.render(new Request('http://test/notes/cantor'));
  const html=await response.text();
  assert.match(html,/data-workspace-note="cantor"/);
  assert.match(html,/data-edit[^>]*>نوشتن/);
  assert.doesNotMatch(html,/data-chat-form/);
});

test('Node adapter retains the configured local Host for CSRF and ignores untrusted hosts',async()=>{
  const {NodeApp}=await import(require.resolve('astro/app/node'));
  const request=NodeApp.createRequest({method:'GET',url:'/api/auth/me',headers:{host:'127.0.0.1:4323'},socket:{}},{allowedDomains:manifest.allowedDomains});
  assert.equal(new URL(request.url).origin,'http://127.0.0.1:4323');
  const hostile=NodeApp.createRequest({method:'GET',url:'/api/auth/me',headers:{host:'evil.invalid'},socket:{}},{allowedDomains:manifest.allowedDomains});
  assert.notEqual(new URL(hostile.url).hostname,'evil.invalid');
});

test('Excalidraw fonts are included in the Astro static deployment',async()=>{
 const fonts=new URL('../../frontend/dist/client/excalidraw/fonts/Excalifont/',import.meta.url);
 assert.ok((await readdir(fonts)).some(name=>name.endsWith('.woff2')));
});

test('Built Astro route renders native compressed Obsidian drawings without a PNG export',async()=>{
 const LZ=require('lz-string');
 const drawing='---\nexcalidraw-plugin: parsed\n---\n## Drawing\n```compressed-json\n'+LZ.compressToBase64(JSON.stringify({type:'excalidraw',elements:[{id:'r',type:'rectangle',x:0,y:0,width:20,height:30}],appState:{},files:{}}))+'\n```';
 const note={slug:'native',title:'Drawing.excalidraw',current_content:drawing};
 globalThis.fetch=async url=>Response.json(String(url).includes('?') ? [note] : note);
 const response=await app.render(new Request('http://test/notes/native'));
 assert.equal(response.status,200);
 const html=await response.text();assert.match(html,/data-excalidraw=/);assert.doesNotMatch(html,/compressed-json/);
});

test('Built Astro SSR routes render Jupyter Notebooks (.ipynb) with KaTeX, code cells, and safe outputs',async()=>{
 const nb=JSON.stringify({
  nbformat:4,
  nbformat_minor:5,
  metadata:{kernelspec:{display_name:'Python 3',language:'python',name:'python3'}},
  cells:[
   {cell_type:'markdown',metadata:{},source:['## حلقهٔ `for` در پایتون\n','مقدار $n^2$ را حساب می‌کنیم.']},
   {cell_type:'code',execution_count:1,metadata:{},source:'for i in range(3):\n    print(i)',outputs:[{output_type:'stream',name:'stdout',text:'0\n1\n2\n'}]}
  ]
 });
 const note={slug:'bp-nb',title:'حلقه for',book_slug:'python-bp',chapter_slug:'01-basics',relative_path:'python-bp/01-basics/loops.ipynb',current_content:nb};
 globalThis.fetch=async url=>Response.json(String(url).includes('?') ? [note] : note);
 const res=await app.render(new Request('http://test/notes/bp-nb'));
 assert.equal(res.status,200);
 const html=await res.text();
 assert.match(html,/class="nb-notebook"/);
 assert.match(html,/class="katex"/);
 assert.match(html,/In \[1\]:/);
 assert.match(html,/data-ipynb-download/);
 assert.match(html,/حلقهٔ/);

 globalThis.fetch=async()=>Response.json({id:'00000000-0000-4000-8000-000000000099',kind:'note',title:'حلقه for',content:nb,visibility:'public',verified:true,notes:[],tree:[]});
 const pubRes=await app.render(new Request('http://test/published/00000000-0000-4000-8000-000000000099'));
 assert.equal(pubRes.status,200);
 const pubHtml=await pubRes.text();
 assert.match(pubHtml,/class="nb-notebook"/);
 assert.match(pubHtml,/data-copy-code/);
});

test('Personal library note route renders newly created empty notes and .ipynb notebooks without NoteProperties TypeError',async()=>{
 globalThis.fetch=async()=>Response.json({id:'cd2b6533-b6e0-438d-b86b-0d4512084b8d',kind:'note',title:'بببب',content:'',notes:[]});
 const emptyRes=await app.render(new Request('http://test/library/cd2b6533-b6e0-438d-b86b-0d4512084b8d?edit=1'));
 assert.equal(emptyRes.status,200);
 const emptyHtml=await emptyRes.text();
 assert.doesNotMatch(emptyHtml,/Internal server error/i);
 assert.match(emptyHtml,/بببب/);
 assert.match(emptyHtml,/data-workspace-note="cd2b6533-b6e0-438d-b86b-0d4512084b8d"/);

 const nb=JSON.stringify({nbformat:4,nbformat_minor:5,cells:[{cell_type:'code',execution_count:1,source:'print(42)',outputs:[{output_type:'stream',name:'stdout',text:'42\n'}]}]});
 globalThis.fetch=async()=>Response.json({id:'00000000-0000-4000-8000-000000000077',kind:'note',title:'نوتبوک من',content:nb,notes:[]});
 const nbRes=await app.render(new Request('http://test/library/00000000-0000-4000-8000-000000000077'));
 assert.equal(nbRes.status,200);
 const nbHtml=await nbRes.text();
 assert.doesNotMatch(nbHtml,/Internal server error/i);
 assert.match(nbHtml,/class="nb-notebook"/);
});

test('Phase A SSR reader deduplicates leading H1, renders instructor/theory_scope/superseded_by, tabs, quiz, eqref, and _order.yaml tree', async () => {
  const theory = {
    slug: 'theory-groups',
    title: 'نظریه گروه‌ها',
    current_content: '---\nuid: "MK-TH01"\ntitle_fa: "نظریهٔ گروه‌ها"\n---\n# نظریه گروه‌ها\nمتن نظریه.',
    current_hash: 'h-th',
    relative_path: 'alg/01-ch/theory.md',
    render_meta: { nav: { book_title: 'جبر نمونه', ranks: [1, 0] } },
  };
  const replacement = {
    slug: 'new-def',
    title: 'تعریف جدید',
    current_content: '---\nuid: "MK-ND01"\ntitle_fa: "تعریف به‌روزشده"\n---\n# تعریف جدید\nمتن جایگزین.',
    current_hash: 'h-nd',
    relative_path: 'alg/01-ch/new-def.md',
    render_meta: { nav: { book_title: 'جبر نمونه', ranks: [1, 1] } },
  };
  const mainNote = {
    slug: 'phase-a-note',
    title: 'یادداشت فاز الف',
    current_hash: 'h-main',
    relative_path: 'alg/00-moc.md',
    render_meta: { nav: { book_title: 'جبر نمونه', ranks: [0] } },
    current_content: [
      '---',
      'uid: "MK-PA01"',
      'kind: "assertion"',
      'status: "deprecated"',
      'superseded_by: "[[MK-ND01]]"',
      'theory_scope: "[[MK-TH01]]"',
      'instructor: "دکتر علائیان"',
      '---',
      '# یادداشت فاز الف',
      '',
      '$$\n\\begin{equation}\n\\label{eq:euler}\ne^{i\\pi} + 1 = 0\n\\end{equation}\n$$',
      '',
      'بر اساس \\eqref{eq:euler} و $\\mathbb{1}_A$:',
      '',
      '> [!proof]- اثبات',
      '> ### گام ۱: شروع',
      '> متن گام.',
      '',
      '::::tabs',
      ':::tab[نمای اول]',
      'متن تب اول.',
      ':::',
      ':::tab[نمای دوم]',
      'متن تب دوم.',
      ':::',
      '::::',
      '',
      '```quiz',
      "prompt: 'کدام صحیح است؟'",
      'options:',
      "  - text: '$1$'",
      '    correct: true',
      "  - text: '$0$'",
      '    correct: false',
      '```',
    ].join('\n'),
  };

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('/api/catalogue/meta')) {
      return Response.json([mainNote, theory, replacement].map(({ current_content: _, ...m }) => m));
    }
    if (s.includes('?')) return Response.json([mainNote, theory, replacement]);
    if (s.endsWith('/api/notes/phase-a-note')) return Response.json(mainNote);
    if (s.endsWith('/api/notes/theory-groups')) return Response.json(theory);
    return Response.json(replacement);
  };

  const res = await app.render(new Request('http://test/notes/phase-a-note'));
  assert.equal(res.status, 200);
  const html = await res.text();
  const dom = new JSDOM(html);

  // Leading H1 suppressed outer H1 so total <h1> count is strictly 1
  assert.equal(dom.window.document.querySelectorAll('h1').length, 1);
  assert.equal(dom.window.document.querySelectorAll('.workspace-document > h1').length, 0);

  // NoteProperties displays instructor, resolved theory_scope, and superseded_by links
  assert.match(html, /دکتر علائیان/);
  assert.match(html, /href="\/notes\/theory-groups"[^>]*>\s*نظریهٔ گروه‌ها\s*<\/a>/);
  assert.match(html, /href="\/notes\/new-def"[^>]*>\s*تعریف به‌روزشده\s*<\/a>/);

  // eqref, proof step heading, umko-tabs, and quiz SSR host
  assert.match(html, /href="#eq-euler" class="umko-eqref"/);
  assert.match(html, /class="proof-step-title"/);
  assert.match(html, /<umko-tabs/);
  assert.match(html, /data-umko-quiz=/);

  // /api/library-tree honors _order.yaml nav book_title and order ranks
  const treeRes = await app.render(new Request('http://test/api/library-tree'));
  assert.equal(treeRes.status, 200);
  const tree = await treeRes.json();
  assert.equal(tree[0].label, 'جبر نمونه');
  assert.equal(tree[0].items[0].label, 'یادداشت فاز الف');
  assert.equal(tree[0].items[1].label, '01-ch');
});

test('Bilingual UMKO v2.0 SSR reader renders locale switcher, dir/lang, locale-aware wikilinks, directive #id transclusion, and bilingual sidebar tree', async () => {
  const thmFa = {
    slug: 'theorem-heine-borel',
    title: 'قضیهٔ هاینه–بورل',
    current_hash: 'h-hb-fa',
    book_slug: 'foundations-to-topology',
    chapter_slug: 'ch08-rudin-basic-topology',
    relative_path: 'foundations-to-topology/ch08-rudin-basic-topology/theorem-heine-borel.md',
    render_meta: {
      lang: 'fa',
      canonical_slug: 'theorem-heine-borel',
      peer_slug: 'theorem-heine-borel--en',
      title_fa: 'قضیهٔ هاینه–بورل',
      title_en: 'Heine-Borel Theorem',
      slogan_fa: 'در $\\mathbb{R}^k$ فشردگی معادل بسته و کران‌دار بودن است.',
      slogan_en: 'In $\\mathbb{R}^k$, compact equals closed and bounded.',
      nav: {
        ranks: [8, 1],
        folder_titles: { 'ch08-rudin-basic-topology': 'فصل ۸ توپولوژی مقدماتی' },
      },
    },
    current_content: [
      '---',
      'uid: "FT-HB01"',
      'slug: "theorem-heine-borel"',
      'lang: "fa"',
      'kind: "assertion"',
      'title_fa: "قضیهٔ هاینه–بورل"',
      'title_en: "Heine-Borel Theorem"',
      'slogan_fa: "در $\\\\mathbb{R}^k$ فشردگی معادل بسته و کران‌دار بودن است."',
      '---',
      ':::theorem[قضیهٔ هاینه–بورل]{#statement}',
      'هر زیرمجموعهٔ بسته و کران‌دار از $\\mathbb{R}^k$ فشرده است.',
      ':::',
      '',
      'برای جزئیات ببینید: [[proof-heine-borel]].',
      '',
      '![[proof-heine-borel#proof]]',
    ].join('\n'),
  };

  const proofFa = {
    slug: 'proof-heine-borel',
    title: 'برهان قضیهٔ هاینه–بورل',
    current_hash: 'h-phb-fa',
    book_slug: 'foundations-to-topology',
    chapter_slug: 'ch08-rudin-basic-topology',
    relative_path: 'foundations-to-topology/ch08-rudin-basic-topology/proof-heine-borel.md',
    render_meta: {
      lang: 'fa',
      canonical_slug: 'proof-heine-borel',
      peer_slug: 'proof-heine-borel--en',
      title_fa: 'برهان قضیهٔ هاینه–بورل',
      title_en: 'Proof of the Heine-Borel Theorem',
      nav: {
        ranks: [8, 2],
        folder_titles: { 'ch08-rudin-basic-topology': 'فصل ۸ توپولوژی مقدماتی' },
      },
    },
    current_content: [
      '---',
      'uid: "FT-PHB01"',
      'slug: "proof-heine-borel"',
      'lang: "fa"',
      'title_fa: "برهان قضیهٔ هاینه–بورل"',
      'title_en: "Proof of the Heine-Borel Theorem"',
      '---',
      ':::::proof[برهان]{#proof}',
      'گام اصلی برهان فارسی در $\\mathbb{R}^k$.',
      ':::::',
    ].join('\n'),
  };

  const thmEn = {
    slug: 'theorem-heine-borel--en',
    title: 'Heine-Borel Theorem',
    current_hash: 'h-hb-en',
    book_slug: 'foundations-to-topology-en',
    chapter_slug: 'ch08-rudin-basic-topology',
    relative_path: 'foundations-to-topology-en/ch08-rudin-basic-topology/theorem-heine-borel.md',
    render_meta: {
      lang: 'en',
      canonical_slug: 'theorem-heine-borel',
      peer_slug: 'theorem-heine-borel',
      title_fa: 'قضیهٔ هاینه–بورل',
      title_en: 'Heine-Borel Theorem',
      slogan_fa: 'در $\\mathbb{R}^k$ فشردگی معادل بسته و کران‌دار بودن است.',
      slogan_en: 'In $\\mathbb{R}^k$, compact equals closed and bounded.',
      nav: {
        ranks: [8, 1],
        folder_titles: { 'ch08-rudin-basic-topology': 'Ch 8: Basic Topology' },
      },
    },
    current_content: [
      '---',
      'uid: "FT-HB01"',
      'slug: "theorem-heine-borel"',
      'lang: "en"',
      'kind: "assertion"',
      'title_fa: "قضیهٔ هاینه–بورل"',
      'title_en: "Heine-Borel Theorem"',
      'slogan_en: "In $\\\\mathbb{R}^k$, compact equals closed and bounded."',
      '---',
      ':::theorem[Heine-Borel Theorem]{#statement}',
      'Every closed and bounded subset of $\\mathbb{R}^k$ is compact.',
      ':::',
      '',
      'See [[proof-heine-borel]] for details.',
      '',
      '![[proof-heine-borel#proof]]',
    ].join('\n'),
  };

  const proofEn = {
    slug: 'proof-heine-borel--en',
    title: 'Proof of the Heine-Borel Theorem',
    current_hash: 'h-phb-en',
    book_slug: 'foundations-to-topology-en',
    chapter_slug: 'ch08-rudin-basic-topology',
    relative_path: 'foundations-to-topology-en/ch08-rudin-basic-topology/proof-heine-borel.md',
    render_meta: {
      lang: 'en',
      canonical_slug: 'proof-heine-borel',
      peer_slug: 'proof-heine-borel',
      title_fa: 'برهان قضیهٔ هاینه–بورل',
      title_en: 'Proof of the Heine-Borel Theorem',
      nav: {
        ranks: [8, 2],
        folder_titles: { 'ch08-rudin-basic-topology': 'Ch 8: Basic Topology' },
      },
    },
    current_content: [
      '---',
      'uid: "FT-PHB01"',
      'slug: "proof-heine-borel"',
      'lang: "en"',
      'title_fa: "برهان قضیهٔ هاینه–بورل"',
      'title_en: "Proof of the Heine-Borel Theorem"',
      '---',
      ':::::proof[Proof]{#proof}',
      'Core English proof step in $\\mathbb{R}^k$.',
      ':::::',
    ].join('\n'),
  };

  const allNotes = [thmFa, proofFa, thmEn, proofEn];
  const bySlugMap = new Map(allNotes.map((n) => [n.slug, n]));

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('/api/catalogue/meta')) {
      return Response.json(allNotes.map(({ current_content: _, ...m }) => m));
    }
    if (s.includes('?')) return Response.json(allNotes);
    for (const [k, v] of bySlugMap) {
      if (s.endsWith(`/api/notes/${k}`)) return Response.json(v);
    }
    return new Response(null, { status: 404 });
  };

  // 1. Persian note
  const faRes = await app.render(new Request('http://test/notes/theorem-heine-borel'));
  assert.equal(faRes.status, 200);
  const faHtml = await faRes.text();
  assert.match(faHtml, /<article class="note" dir="rtl" lang="fa"/);
  assert.match(faHtml, /نسخهٔ رسمی/);
  assert.match(faHtml, /پیوندهای این یادداشت/);
  assert.match(faHtml, /href="\/notes\/theorem-heine-borel--en"[^>]*>English<\/a>/);
  assert.match(faHtml, /href="\/notes\/proof-heine-borel"[^>]*>برهان قضیهٔ هاینه–بورل<\/a>/);
  assert.match(faHtml, /class="umko-transclusion transclusion"/);
  assert.match(faHtml, /گام اصلی برهان فارسی/);
  assert.doesNotMatch(faHtml, /Core English proof step/);

  // 2. English note
  const enRes = await app.render(new Request('http://test/notes/theorem-heine-borel--en'));
  assert.equal(enRes.status, 200);
  const enHtml = await enRes.text();
  assert.match(enHtml, /<article class="note" dir="ltr" lang="en"/);
  assert.match(enHtml, /Canonical Version/);
  assert.match(enHtml, /Outgoing Links/);
  assert.match(enHtml, /compact equals closed and bounded/);
  assert.match(enHtml, /href="\/notes\/theorem-heine-borel"[^>]*>فارسی<\/a>/);
  assert.match(enHtml, /href="\/notes\/proof-heine-borel--en"[^>]*>Proof of the Heine-Borel Theorem<\/a>/);
  assert.match(enHtml, /class="umko-transclusion transclusion"/);
  assert.match(enHtml, /Core English proof step/);
  assert.doesNotMatch(enHtml, /گام اصلی برهان فارسی/);

  // 3. Bilingual sidebar tree registers both book titles and chapter labels
  const treeRes = await app.render(new Request('http://test/api/library-tree'));
  assert.equal(treeRes.status, 200);
  const tree = await treeRes.json();
  const labels = tree.map((b) => b.label);
  assert.ok(labels.includes('مبانی منطق، برهان و نظریهٔ مجموعه‌ها'));
  assert.ok(labels.includes('Foundations: Logic, Proofs & Set Theory (EN)'));
  const faBook = tree.find((b) => b.label === 'مبانی منطق، برهان و نظریهٔ مجموعه‌ها');
  const enBook = tree.find((b) => b.label === 'Foundations: Logic, Proofs & Set Theory (EN)');
  assert.equal(faBook.items[0].label, 'فصل ۸ توپولوژی مقدماتی');
  assert.equal(enBook.items[0].label, 'Ch 8: Basic Topology');
});

test('POST /api/preview with x-preview-blocks renders UMKO v2.0 containers cleanly', async () => {
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('/api/auth/me')) return Response.json({ id: 'u1', email: 'a@b.c' });
    if (s.endsWith('/api/catalogue/meta')) return Response.json([]);
    if (s.includes('?')) return Response.json([]);
    return new Response(null, { status: 404 });
  };
  const sampleMd = [
    ':::pitfall[برداشت نادرست]{#pitfall}',
    'متن توضیحی.',
    ':::',
    '',
    ':::quick-check[آیا درست است؟]{answer="true"}',
    'بله.',
    ':::',
  ].join('\n');
  const res = await app.render(
    new Request('http://127.0.0.1:4321/api/preview', {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:4321',
        'X-Requested-With': 'MathGarden',
        'Content-Type': 'text/markdown',
        'x-preview-blocks': '1',
      },
      body: sampleMd,
    }),
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.blocks.length, 2);
  assert.match(data.blocks[0].html, /umko-box/);
  assert.doesNotMatch(data.blocks[0].html, /href="#pitfall"/);
  assert.match(data.blocks[1].html, /umko-quick-check/);
});
