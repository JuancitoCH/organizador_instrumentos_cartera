// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mountApp, renderApp, type AppHandle } from '../src/presentation/app';
import { createState } from '../src/presentation/state';
import { demoDashboard } from '../src/presentation/demo';
import {
  availableSteps,
  hasSeenTour,
  markTourSeen,
  TOUR_SEEN_KEY,
  TOUR_STEPS,
  tourSelector,
} from '../src/presentation/tour';

const TODAY = '2026-12-14';

function fragment(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host;
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

describe('tour steps', () => {
  it('has a target on screen for every demo step and the start step on the empty view', () => {
    const demo = createState('light');
    demo.view = 'demo';
    demo.dashboard = demoDashboard;
    const demoDom = fragment(renderApp(demo, TODAY));
    const emptyDom = fragment(renderApp(createState('light'), TODAY));

    for (const step of TOUR_STEPS) {
      if (step.target === undefined) continue;
      const host = step.target === 'start' ? emptyDom : demoDom;
      expect(host.querySelector(tourSelector(step.target)), step.target).not.toBeNull();
    }
  });

  it('keeps only steps whose target is rendered, so progress counts are honest', () => {
    const host = fragment('<button data-tour="help"></button>');
    const steps = availableSteps(host);

    expect(steps.map((step) => step.target)).toEqual([undefined, 'help']);
  });

  it('uses plain text copy, because driver.js renders it as HTML', () => {
    for (const step of TOUR_STEPS) {
      expect(step.title).not.toMatch(/[<>&]/);
      expect(step.description).not.toMatch(/[<>&]/);
    }
  });
});

describe('tour seen flag', () => {
  beforeEach(() => window.localStorage.clear());

  it('is unset until the tour closes once', () => {
    expect(hasSeenTour()).toBe(false);
    markTourSeen();
    expect(hasSeenTour()).toBe(true);
    expect(window.localStorage.getItem(TOUR_SEEN_KEY)).not.toBeNull();
  });
});

describe('tour in the app', () => {
  let root: HTMLElement;
  let handle: AppHandle | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    handle?.destroy();
    handle = null;
    root.remove();
    document.querySelectorAll('.driver-popover, .driver-overlay').forEach((node) => node.remove());
  });

  it('does not start on its own unless asked', async () => {
    handle = mountApp(root, { today: TODAY });
    await nextFrame();

    expect(document.querySelector('.driver-popover')).toBeNull();
    expect(handle.getState().view).toBe('empty');
  });

  it('starts on first visit with the demo behind it, and not again once seen', async () => {
    handle = mountApp(root, { today: TODAY, autoTour: true });
    await nextFrame();

    expect(handle.getState().view).toBe('demo');
    expect(document.querySelector('.driver-popover-title')?.textContent).toBe(
      'Bienvenido a Cartera',
    );

    handle.destroy();
    document.querySelectorAll('.driver-popover, .driver-overlay').forEach((node) => node.remove());
    markTourSeen();
    handle = mountApp(root, { today: TODAY, autoTour: true });
    await nextFrame();

    expect(document.querySelector('.driver-popover')).toBeNull();
    expect(handle.getState().view).toBe('empty');
  });

  it('reopens from the Help button and returns to the start screen on close', async () => {
    markTourSeen();
    handle = mountApp(root, { today: TODAY });
    root.querySelector<HTMLButtonElement>('[data-action="start-tour"]')!.click();

    expect(handle.getState().view).toBe('demo');
    expect(document.querySelector('.driver-popover-progress-text')?.textContent).toBe(
      `1 de ${TOUR_STEPS.length}`,
    );

    document.querySelector<HTMLButtonElement>('.driver-popover-close-btn')!.click();
    await nextFrame();

    expect(document.querySelector('.driver-popover')).toBeNull();
    expect(handle.getState().view).toBe('empty');
  });
});
