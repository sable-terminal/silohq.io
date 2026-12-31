// What a result's structure says (spec 31.4), and the archetype it is drawn as: the server's own module, so an answer
// on screen and the same answer exported (a chart in a document, a picture of one) are one picture
// (app/server/src/services/render/structure.service.ts).

import type { Output } from '../api/client.api.ts';

export type Result = Output<'readResult'>;
export type Column = Result['columns'][number];
export type Measure = Result['measures'][number];

export {
  ARCHETYPES, ARCHETYPE_LABEL, DRAWN, MINIMUM, chosenOf, countedOf, defaultRepresentation, shapeOf, tileArchetype,
  type Archetype, type Shape, type Structure,
} from '../../../server/src/services/render/structure.service.ts';
