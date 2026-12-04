/**
 * Light-DOM `<umko-tabs>` Web Component (zero React hydration):
 *  - Manages accessible `role="tablist"` / `role="tab"` / `role="tabpanel"` state.
 *  - Supports RTL-aware arrow-key navigation (`ArrowLeft` = next in RTL, `ArrowRight` = prev).
 *  - Dispatches `umko:tab-visible` on the active panel so embedded charts can resize.
 */
export class UmkoTabsElement extends HTMLElement {
  private bound = false;

  connectedCallback(): void {
    if (this.bound) return;
    this.bound = true;

    const tablist = this.getTabList();
    if (!tablist) return;

    tablist.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[role="tab"]');
      if (!btn || !tablist.contains(btn)) return;
      const tabs = this.getTabs();
      const idx = tabs.indexOf(btn);
      if (idx >= 0) this.activate(idx, false);
    });

    tablist.addEventListener('keydown', (event) => {
      const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[role="tab"]');
      if (!btn || !tablist.contains(btn)) return;
      const tabs = this.getTabs();
      const cur = tabs.indexOf(btn);
      if (cur < 0 || !tabs.length) return;

      const isRtl = getComputedStyle(this).direction === 'rtl';
      let nextIdx = -1;

      if (event.key === 'ArrowLeft') {
        nextIdx = isRtl ? (cur + 1) % tabs.length : (cur - 1 + tabs.length) % tabs.length;
      } else if (event.key === 'ArrowRight') {
        nextIdx = isRtl ? (cur - 1 + tabs.length) % tabs.length : (cur + 1) % tabs.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = tabs.length - 1;
      }

      if (nextIdx >= 0) {
        event.preventDefault();
        this.activate(nextIdx, true);
      }
    });
  }

  private getTabList(): HTMLElement | null {
    return Array.from(this.children).find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.getAttribute('role') === 'tablist',
    ) ?? null;
  }

  private getTabs(): HTMLButtonElement[] {
    const tablist = this.getTabList();
    if (!tablist) return [];
    return Array.from(tablist.children).filter(
      (child): child is HTMLButtonElement =>
        child instanceof HTMLButtonElement && child.getAttribute('role') === 'tab',
    );
  }

  private getPanels(): HTMLElement[] {
    return Array.from(this.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.getAttribute('role') === 'tabpanel',
    );
  }

  public activate(index: number, focusTab = false): void {
    const tabs = this.getTabs();
    const panels = this.getPanels();
    if (!tabs.length || index < 0 || index >= tabs.length) return;

    tabs.forEach((tab, i) => {
      const selected = i === index;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
    });

    panels.forEach((panel, i) => {
      panel.hidden = i !== index;
    });

    const activeTab = tabs[index];
    const activePanel = panels[index];
    if (focusTab) activeTab.focus();
    if (activePanel) {
      activePanel.dispatchEvent(
        new CustomEvent('umko:tab-visible', {
          bubbles: true,
          detail: { index, panel: activePanel, tab: activeTab },
        }),
      );
    }
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('umko-tabs')) {
  customElements.define('umko-tabs', UmkoTabsElement);
}
