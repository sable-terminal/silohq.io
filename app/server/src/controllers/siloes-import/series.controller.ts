// The series Silo endpoints (D311): thin, over services/siloes-import/seriesSilo.service.ts.

import type * as c from '../../contracts/siloes/series.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import { loadSiloView } from '../../services/siloes-capture/deps.service.ts';
import type { ImportDeps } from '../../services/siloes-import/import.service.ts';
import { appendSeriesPoints, createSeriesSilo, readSeriesSiloTotals } from '../../services/siloes-import/seriesSilo.service.ts';

export function seriesController(deps: ImportDeps): {
  createSeriesSilo: RouteHandlers<typeof c.createSeriesSilo>;
  appendSeriesPoints: RouteHandlers<typeof c.appendSeriesPoints>;
  readSeriesSiloTotals: RouteHandlers<typeof c.readSeriesSiloTotals>;
} {
  return {
    createSeriesSilo: {
      handle: (input, ctx) => createSeriesSilo(deps, ctx, input.body),
      resultRef: (out) => out.id,
      replay: (ref, ctx) => loadSiloView(deps, ctx, ref!),
    },
    appendSeriesPoints: {
      handle: (input, ctx) => appendSeriesPoints(deps, ctx, input.params.siloId, input.body),
      // A retry is told what the first call wrote, from its counts; nothing is written twice.
      resultRef: (out) => `${out.series}.${out.points}.${out.days}`,
      replay: async (ref) => {
        const [series, points, days] = (ref ?? '0.0.0').split('.').map(Number);
        return { series: series!, points: points!, days: days! };
      },
    },
    readSeriesSiloTotals: {
      handle: (input, ctx) => readSeriesSiloTotals(deps, ctx, input.params.siloId),
    },
  };
}
