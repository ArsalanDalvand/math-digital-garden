import { showToast } from './toast';

declare global {
  interface Window {
    __gardenSelectionBarBound?: boolean;
    __gardenPendingSelectionQuote?: string;
  }
}

function serializeFragmentWithLatex(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent || '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return '';
  }

  if (node instanceof Element) {
    if (node.classList.contains('umko-sidenote') || node.classList.contains('umko-sidenote-toggle')) {
      return '';
    }
    if (node.classList.contains('katex-display')) {
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
      if (tex) return `\n$$${tex}$$\n`;
    }
    if (node.classList.contains('katex')) {
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
      if (tex) return `$${tex}$`;
    }
  }

  let out = '';
  for (const child of node.childNodes) {
    out += serializeFragmentWithLatex(child);
  }
  if (
    node instanceof Element &&
    /^(P|LI|DIV|SECTION|H1|H2|H3|H4|BLOCKQUOTE)$/.test(node.tagName)
  ) {
    out += '\n';
  }
  return out;
}

export function extractSelectionWithLatex(range: Range): string {
  const frag = range.cloneContents();
  return serializeFragmentWithLatex(frag)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function initSelectionBar(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  if (window.__gardenSelectionBarBound) return;
  window.__gardenSelectionBarBound = true;

  const bar = document.createElement('div');
  bar.className = 'umko-selection-bar';
  bar.setAttribute('data-selection-bar', '');
  bar.setAttribute('role', 'toolbar');
  bar.hidden = true;

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'umko-selection-bar-btn';
  copyBtn.setAttribute('data-sel-copy', '');

  const proposeBtn = document.createElement('button');
  proposeBtn.type = 'button';
  proposeBtn.className = 'umko-selection-bar-btn';
  proposeBtn.setAttribute('data-sel-propose', '');

  const commentBtn = document.createElement('button');
  commentBtn.type = 'button';
  commentBtn.className = 'umko-selection-bar-btn';
  commentBtn.setAttribute('data-sel-comment', '');

  bar.append(copyBtn, proposeBtn, commentBtn);
  document.body.append(bar);

  let currentText = '';
  let currentIsEn = false;
  let updateTimer: ReturnType<typeof setTimeout> | undefined;

  const hideBar = (clearSelection = false) => {
    clearTimeout(updateTimer);
    bar.hidden = true;
    currentText = '';
    if (clearSelection) {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Ignore selection clear error
      }
    }
  };

  const applyLocale = (isEn: boolean) => {
    currentIsEn = isEn;
    bar.dir = isEn ? 'ltr' : 'rtl';
    bar.setAttribute('aria-label', isEn ? 'Selection quick actions' : 'ابزارک سریع انتخاب متن');
    copyBtn.textContent = isEn ? 'Copy LaTeX' : 'کپی (با LaTeX)';
    proposeBtn.textContent = isEn ? 'Suggest Edit' : 'پیشنهاد اصلاح';
    commentBtn.textContent = isEn ? 'Quote & Discuss' : 'پرسش / دیدگاه';
  };

  const positionBar = (rect: DOMRect) => {
    bar.hidden = false;
    const vw = window.innerWidth;
    const barRect = bar.getBoundingClientRect();
    const bw = barRect.width || 240;
    const bh = barRect.height || 36;
    const pad = 10;

    let left = rect.left + rect.width / 2 - bw / 2;
    left = Math.max(pad, Math.min(vw - bw - pad, left));

    let top = rect.top - bh - 10;
    if (top < 64) {
      top = Math.min(window.innerHeight - bh - pad, rect.bottom + 10);
    }
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
  };

  const evaluateSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      hideBar();
      return;
    }

    const range = sel.getRangeAt(0);
    const container =
      range.commonAncestorContainer instanceof Element
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;

    if (!container) {
      hideBar();
      return;
    }

    const article = container.closest<HTMLElement>('article.note[data-ai-scope="canonical"]');
    if (
      !article ||
      container.closest('.cm-editor, input, textarea, [contenteditable="true"], #inline-note-preview')
    ) {
      hideBar();
      return;
    }

    const extracted = extractSelectionWithLatex(range);
    if (extracted.length < 4) {
      hideBar();
      return;
    }

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hideBar();
      return;
    }

    currentText = extracted;
    const isEn = article.getAttribute('lang') === 'en';
    applyLocale(isEn);
    positionBar(rect);
  };

  const scheduleEval = (event?: Event) => {
    if (event?.target && bar.contains(event.target as Node)) return;
    clearTimeout(updateTimer);
    updateTimer = setTimeout(evaluateSelection, 80);
  };

  document.addEventListener('selectionchange', () => scheduleEval());
  document.addEventListener('mouseup', (e) => scheduleEval(e));
  document.addEventListener('keyup', (e) => scheduleEval(e));
  document.addEventListener('pointerdown', (e) => {
    if (bar.contains(e.target as Node)) return;
    if (window.getSelection()?.isCollapsed) hideBar();
  });

  copyBtn.addEventListener('click', async () => {
    if (!currentText) return;
    const ok = await copyText(currentText);
    if (ok) {
      showToast(
        currentIsEn ? 'Selection copied with LaTeX.' : 'متن همراه با فرمول‌های LaTeX کپی شد.',
        { variant: 'success', durationMs: 2200 },
      );
    }
    hideBar(true);
  });

  proposeBtn.addEventListener('click', async () => {
    if (!currentText) return;
    window.__gardenPendingSelectionQuote = currentText;
    await copyText(currentText);

    const editBtn = document.querySelector<HTMLButtonElement>('[data-edit]');
    if (editBtn && !editBtn.hidden && !editBtn.disabled) {
      editBtn.click();
      showToast(
        currentIsEn
          ? 'Editor opened — selected snippet copied to clipboard.'
          : 'حالت نوشتن باز شد؛ بخش انتخاب‌شده برای ویرایش و «پیشنهاد اصلاح» کپی شد.',
        { variant: 'info', durationMs: 3200 },
      );
    } else {
      showToast(
        currentIsEn
          ? 'Selected text copied. Sign in on this note to submit a change proposal.'
          : 'متن انتخاب‌شده کپی شد. برای ثبت پیشنهاد اصلاح وارد حساب خود شوید.',
        { variant: 'info', durationMs: 3200 },
      );
    }
    hideBar(true);
  });

  commentBtn.addEventListener('click', async () => {
    if (!currentText) return;
    const quote = `> ${currentText.replace(/\n/g, '\n> ')}\n\n`;
    window.__gardenPendingSelectionQuote = quote;
    await copyText(quote);

    const commentsBtn = document.querySelector<HTMLButtonElement>(
      '[data-library-command="comments"]',
    );
    if (commentsBtn) {
      commentsBtn.click();
      setTimeout(() => {
        const area = document.querySelector<HTMLTextAreaElement>(
          '[data-library-body] textarea, textarea[name="content"]',
        );
        if (area && !area.value.trim()) {
          area.value = quote;
          area.focus();
        }
      }, 280);
    } else {
      showToast(
        currentIsEn ? 'Quote copied for discussion.' : 'نقل‌قول برای طرح پرسش یا دیدگاه کپی شد.',
        { variant: 'info', durationMs: 2400 },
      );
    }
    hideBar(true);
  });
}

initSelectionBar();
