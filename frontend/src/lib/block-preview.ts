import { EditorView, Decoration, WidgetType } from '@codemirror/view';
import { StateField, EditorSelection } from '@codemirror/state';
import { findOffsetInBlock, previewBlocks } from './preview-blocks.mjs';

function extractRenderedElementText(el: Element | null | undefined): string {
  if (!el) return '';
  const clone = el.cloneNode(true) as Element;
  for (const btn of clone.querySelectorAll('.katex-copy-btn, button')) {
    btn.remove();
  }
  for (const katexNode of clone.querySelectorAll('.katex')) {
    const tex =
      katexNode.querySelector('annotation[encoding="application/x-tex"]')?.textContent ??
      katexNode.querySelector('annotation')?.textContent;
    if (tex !== undefined && tex !== null) {
      katexNode.replaceWith(document.createTextNode(tex));
    } else {
      for (const mathml of katexNode.querySelectorAll('.katex-mathml')) {
        mathml.remove();
      }
    }
  }
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

class RenderedBlock extends WidgetType {
  private observer?: ResizeObserver;

  constructor(
    readonly raw: string,
    readonly from: number,
    readonly render: (raw: string) => Promise<string>,
  ) {
    super();
  }
  eq(other: RenderedBlock) {
    return other.raw === this.raw && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'note live-rendered-block';
    dom.setAttribute('aria-label', 'بخش یادداشت؛ برای ویرایش انتخاب کنید');
    dom.tabIndex = 0;

    if (typeof ResizeObserver !== 'undefined') {
      let lastH = -1;
      this.observer = new ResizeObserver((entries) => {
        const h = entries[0]?.contentRect.height ?? dom.getBoundingClientRect().height;
        if (Math.abs(h - lastH) >= 0.5) {
          lastH = h;
          view.requestMeasure();
        }
      });
      this.observer.observe(dom);
    }

    const activate = (mouseEvent?: MouseEvent) => {
      let targetAnchor = this.from;

      if (mouseEvent) {
        const el = (mouseEvent.target as HTMLElement | null)?.closest(
          '.katex-display, li, p, h1, h2, h3, h4, h5, h6, blockquote, tr, summary, [data-callout-title], .callout-title, .umko-callout-title',
        );
        const clickedText = extractRenderedElementText(el);
        const rect = dom.getBoundingClientRect();
        const frac =
          rect.height > 0 ? Math.max(0, Math.min(1, (mouseEvent.clientY - rect.top) / rect.height)) : 0;
        const matched = findOffsetInBlock(this.raw, this.from, clickedText, frac);
        if (matched !== null) {
          targetAnchor = matched;
        }
      }

      view.dispatch({ selection: EditorSelection.cursor(targetAnchor), scrollIntoView: false });
      view.focus();
    };

    dom.addEventListener('mousedown', (e) => {
      if ((e.target as Element).closest('a,button,input,summary')) return;
      e.preventDefault();
      activate(e);
    });
    dom.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        activate();
      }
    });
    dom.textContent = this.raw;
    this.render(this.raw)
      .then((html) => {
        if (dom.isConnected) {
          dom.innerHTML = html;
          view.requestMeasure();
        }
      })
      .catch(() => {
        dom.title = 'پیش‌نمایش در دسترس نیست؛ برای ویرایش انتخاب کنید';
      });
    return dom;
  }
  destroy() {
    this.observer?.disconnect();
    this.observer = undefined;
  }
  ignoreEvent() {
    return true;
  }
}

/** Inactive top-level Markdown blocks use the same server renderer as reading. */
export function blockPreview(render: (raw: string) => Promise<string>) {
  let activated = false;
  let lastRaw: string | undefined;
  let blocks: ReturnType<typeof previewBlocks> = [];
  const build = (state: any) => {
    const raw = state.doc.toString();
    if (raw !== lastRaw) {
      blocks = previewBlocks(raw);
      lastRaw = raw;
    }
    const selection = state.selection.main;
    const ranges: any[] = [];
    for (const { from, to } of blocks) {
      if (
        activated &&
        (selection.empty
          ? selection.from >= from && selection.from <= to
          : selection.from < to && selection.to > from)
      ) {
        continue;
      }
      ranges.push(
        Decoration.replace({
          widget: new RenderedBlock(raw.slice(from, to), from, render),
          block: true,
        }).range(from, to),
      );
    }
    return Decoration.set(ranges, true);
  };
  return StateField.define({
    create: build,
    update: (value, tr) => {
      if (tr.selection || tr.docChanged) activated = true;
      return tr.docChanged || tr.selection ? build(tr.state) : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}
