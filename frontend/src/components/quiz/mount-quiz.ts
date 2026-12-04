import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import QuizIsland, { type QuizPayload } from './QuizIsland';

const mountedHosts = new WeakSet<Element>();

function hydrateHost(host: HTMLElement): void {
  if (mountedHosts.has(host)) return;
  const raw = host.getAttribute('data-umko-quiz');
  if (!raw) return;

  try {
    const payload = JSON.parse(raw) as QuizPayload;
    mountedHosts.add(host);
    host.replaceChildren();
    const root = createRoot(host);
    root.render(createElement(QuizIsland, { quiz: payload }));
  } catch {
    /* Leave static SSR quiz preview visible if payload fails to parse. */
  }
}

/**
 * Lazily hydrate `.umko-quiz-host[data-umko-quiz]` elements only when scrolled near
 * the viewport (`client:visible` semantics) with 0 KB KaTeX on the client.
 */
export function observeQuizzes(root: ParentNode = document): void {
  const hosts = Array.from(root.querySelectorAll<HTMLElement>('.umko-quiz-host[data-umko-quiz]'));
  if (!hosts.length) return;

  if (typeof IntersectionObserver === 'undefined') {
    for (const host of hosts) hydrateHost(host);
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target as HTMLElement;
        observer.unobserve(target);
        hydrateHost(target);
      }
    },
    { rootMargin: '200px 0px' },
  );

  for (const host of hosts) {
    if (!mountedHosts.has(host)) observer.observe(host);
  }
}
