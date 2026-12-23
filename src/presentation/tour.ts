import { driver, type DriveStep, type Driver } from 'driver.js';
import 'driver.js/dist/driver.css';

/** Bump the suffix when the tour changes enough that returning users should see it again. */
export const TOUR_SEEN_KEY = 'cartera.tour.v1';

export interface TourStep {
  /** `[data-tour="…"]` target; omitted for a centered step. */
  target?: string;
  title: string;
  description: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
}

/**
 * Plain text only: driver.js writes titles and descriptions with innerHTML,
 * so nothing user-provided may ever reach these strings.
 */
export const TOUR_STEPS: readonly TourStep[] = [
  {
    title: 'Bienvenido a Cartera',
    description:
      'Registrá tus CEDEARs, acciones, bonos y fondos y mirá cuánto rinden. Todo queda en tu computadora: nada se sube a internet. Esta guía dura un minuto.',
  },
  {
    target: 'holdings',
    title: '1. Tus tenencias',
    description:
      'Arriba ves el valor total, el costo y el resultado. Cada fila muestra cantidad, precio, costo promedio (CPP), valor y ganancia.',
    side: 'bottom',
  },
  {
    target: 'new-operation',
    title: '2. Cargá compras y ventas',
    description:
      'Escribí el ticker (AAPL, AL30, GGAL) y la app detecta el tipo, trae el precio y el dólar MEP. Para un fondo común elegí «Fondo común (FCI)» y buscalo por nombre.',
    side: 'bottom',
  },
  {
    target: 'market',
    title: '3. Precios al día',
    description:
      'Los precios no cambian solos. Tocá «Actualizar» cuando quieras: acciones y bonos vienen de Data912, fondos de ArgentinaDatos.',
    side: 'left',
  },
  {
    target: 'valuation',
    title: '4. Valuación y rendimiento',
    description:
      'Cargá el efectivo y el dólar de valuación. Cada valuación guarda una foto de tu cartera: en la pestaña Rendimiento ves cómo evoluciona, calculada a partir de tus compras, ventas y cobros.',
    side: 'left',
  },
  {
    target: 'file',
    title: '5. Tu archivo',
    description:
      'La cartera vive en un archivo .cartera, cifrado con tu passphrase si elegiste una. Guardá después de cada cambio. Si perdés la passphrase no hay forma de recuperarla.',
    side: 'bottom',
  },
  {
    target: 'preferences',
    title: '6. Tema y ajustes',
    description:
      'Cambiá entre claro, oscuro o el del sistema, elegí la moneda de visualización y cuándo marcar un precio como viejo.',
    side: 'bottom',
  },
  {
    target: 'help',
    title: '¿Querés repasar?',
    description: 'Tocá este botón cuando quieras para volver a ver esta guía.',
    side: 'bottom',
  },
  {
    target: 'start',
    title: 'Empezá tu cartera',
    description:
      '«Crear cartera» arma un archivo nuevo. Si ya tenés uno, «Abrir cartera». La demo sigue disponible cuando quieras.',
    side: 'top',
  },
];

export function tourSelector(target: string): string {
  return `[data-tour="${target}"]`;
}

/** Steps whose target is on screen now, so the progress count never lies. */
export function availableSteps(
  root: ParentNode,
  steps: readonly TourStep[] = TOUR_STEPS,
): TourStep[] {
  return steps.filter(
    (step) => step.target === undefined || root.querySelector(tourSelector(step.target)) !== null,
  );
}

export function hasSeenTour(): boolean {
  try {
    return window.localStorage.getItem(TOUR_SEEN_KEY) !== null;
  } catch {
    // Without storage the tour would reopen on every load; treat it as seen.
    return true;
  }
}

export function markTourSeen(): void {
  try {
    window.localStorage.setItem(TOUR_SEEN_KEY, new Date().toISOString());
  } catch {
    // A blocked storage API must not break the interface.
  }
}

export interface TourHandle {
  destroy: () => void;
  isActive: () => boolean;
}

export interface TourOptions {
  root: ParentNode;
  steps: readonly TourStep[];
  /** Runs right before a targeted step resolves its element; must be idempotent. */
  beforeStep?: (step: TourStep) => void;
  onClose?: () => void;
}

export function startTour(options: TourOptions): TourHandle {
  const steps = options.steps;
  const driveSteps: DriveStep[] = steps.map((step, index) => ({
    ...(step.target === undefined
      ? {}
      : {
          // driver.js resolves the element lazily on each highlight, so the
          // page can switch views (demo ↔ inicio) right before a step.
          element: () => {
            options.beforeStep?.(step);
            return options.root.querySelector<HTMLElement>(tourSelector(step.target!))!;
          },
        }),
    popover: {
      title: step.title,
      description: step.description,
      ...(step.side === undefined ? {} : { side: step.side, align: 'start' as const }),
      ...(index === 0 ? { showButtons: ['next' as const, 'close' as const] } : {}),
    },
  }));

  const instance: Driver = driver({
    steps: driveSteps,
    animate: !prefersReducedMotion(),
    smoothScroll: !prefersReducedMotion(),
    allowClose: true,
    overlayClickBehavior: 'close',
    overlayOpacity: 0.6,
    stagePadding: 6,
    stageRadius: 6,
    showProgress: true,
    progressText: '{{current}} de {{total}}',
    nextBtnText: 'Siguiente',
    prevBtnText: 'Anterior',
    doneBtnText: 'Listo',
    closeBtnLabel: 'Cerrar guía',
    popoverClass: 'tour-popover',
    disableActiveInteraction: true,
    onDestroyed: () => {
      options.onClose?.();
    },
  });

  instance.drive();
  return {
    destroy: () => instance.destroy(),
    isActive: () => instance.isActive(),
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
