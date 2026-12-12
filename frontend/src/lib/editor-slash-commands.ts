import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';

export interface UmkoSlashTemplate {
  label: string;
  displayFa: string;
  detail: string;
  template: string;
}

export const UMKO_SLASH_COMMANDS: UmkoSlashTemplate[] = [
  {
    label: '/theorem',
    displayFa: 'قضیه (:::theorem)',
    detail: 'بلوک قضیهٔ ساخت‌یافته UMKO با فرض و هدف',
    template: ':::theorem[عنوان قضیه]{#statement}\nفرض کنید :hyp[$X$ مفروض باشد]{#H1}. آنگاه :goal[نتیجه برقرار است]{#G}.\n:::',
  },
  {
    label: '/definition',
    displayFa: 'تعریف (:::definition)',
    detail: 'بلوک تعریف ریاضی',
    template: ':::definition[عنوان تعریف]{#definition}\nمتن تعریف اینجا نوشته می‌شود.\n:::',
  },
  {
    label: '/proof',
    displayFa: 'برهان گام‌به‌گام (:::::proof)',
    detail: 'برهان ساخت‌یافته با گام‌های uses/proves',
    template:
      ':::::proof[برهان]{foldable}\n::::step[گام ۱]{uses="H1" proves="G"}\nاستدلال گام اول اینجا نوشته می‌شود. $\\blacksquare$\n::::\n:::::',
  },
  {
    label: '/step',
    displayFa: 'گام برهان (::::step)',
    detail: 'افزودن یک گام به برهان ساخت‌یافته',
    template: '::::step[عنوان گام]{uses="H1" cites="" proves=""}\nتوضیح گام...\n::::',
  },
  {
    label: '/pitfall',
    displayFa: 'دام آموزشی (:::pitfall)',
    detail: 'هشدار دربارهٔ خطای رایج دانشجویان',
    template: ':::pitfall[دام رایج]\nتوضیح خطای رایج و دلیل نادرستی آن...\n:::',
  },
  {
    label: '/remark',
    displayFa: 'تذکر تاشو (:::remark)',
    detail: 'یادداشت تکمیلی یا چرک‌نویس تاشو',
    template: ':::remark[چرک‌نویس / تذکر]{foldable}\nنکتهٔ تکمیلی...\n:::',
  },
  {
    label: '/cloze',
    displayFa: 'جای‌خالی فعال (:cloze)',
    detail: 'عبارت پنهان برای یادآوری فعال و /practice',
    template: ':cloze[پاسخ کلیدی]{hint="سرنخ کوتاه"}',
  },
  {
    label: '/sidenote',
    displayFa: 'یادداشت حاشیه‌ای (:sidenote)',
    detail: 'توضیح کوتاه تک‌خطی در حاشیهٔ متن',
    template: ':sidenote[یادداشت کوتاه تک‌خطی بدون کروشهٔ تودرتو]',
  },
  {
    label: '/quiz',
    displayFa: 'پرسش چندگزینه‌ای CBM (quiz)',
    detail: 'بلوک آزمون تعاملی با سطح اطمینان',
    template:
      '```quiz\nid: custom-q1\ncbm: true\ntime: 45\nprompt: صورت پرسش اینجا...\noptions:\n  - text: گزینهٔ درست\n    correct: true\n    feedback: توضیح گزینهٔ درست\n  - text: گزینهٔ نادرست\n    correct: false\n    feedback: توضیح گزینهٔ نادرست\n```',
  },
  {
    label: '/geogebra',
    displayFa: 'نمودار تعاملی GeoGebra + کنترل بومی',
    detail: 'آزمایشگاه هندسی یا تحلیلی تعاملی با کنترل‌های OKLCH و POE',
    template:
      '```geogebra\nid: custom-ggb-lab\nappName: graphing\ncaption: شرح نمودار\ncontrols:\n  - name: a\n    type: slider\n    label: "پارامتر $a$"\n    min: -3\n    max: 3\n    step: 0.25\n    default: 1\ncommands:\n  - "a = 1"\n  - "f(x) = a * x^2"\n```',
  },
  {
    label: '/mathplot',
    displayFa: 'نمودار سبک ۶۰fps MathPlot',
    detail: 'رسم آنی SVG برای بازه، دنباله و پنجرهٔ اپسیلونی',
    template:
      '```mathplot\nid: custom-mathplot-lab\ncaption: نمودار تحلیلی سریع\nbounds: [-3, 3, -1, 5]\ncontrols:\n  - name: a\n    type: slider\n    label: "ضریب $a$"\n    min: 0.5\n    max: 3\n    step: 0.25\n    default: 1\nplots:\n  - expr: "a * x^2"\n    color: "#2563eb"\n```',
  },
];

export function matchSlashCommands(query: string): UmkoSlashTemplate[] {
  const clean = query.toLowerCase();
  return UMKO_SLASH_COMMANDS.filter(
    (cmd) =>
      cmd.label.toLowerCase().startsWith(clean) ||
      cmd.label.toLowerCase().includes(clean.slice(1)),
  );
}

export function umkoSlashCompletion(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/(?:^|\s)\/[a-zA-Z0-9_-]*$/);
  if (!word) return null;
  const slashOffset = word.text.indexOf('/');
  if (slashOffset === -1) return null;
  const from = word.from + slashOffset;
  const query = word.text.slice(slashOffset);
  if (query.length === 0) return null;

  const matches = query === '/' ? UMKO_SLASH_COMMANDS : matchSlashCommands(query);
  if (matches.length === 0) return null;

  const options: Completion[] = matches.map((item) => ({
    label: item.label,
    displayLabel: `${item.label} — ${item.displayFa}`,
    detail: item.detail,
    apply: item.template,
    type: 'keyword',
  }));

  return {
    from,
    options,
    validFor: /^\/[a-zA-Z0-9_-]*$/,
  };
}
