// The candidate scorer's base (C.H.A.O.S stage 7, ENG-643): fitted offline on synthetic companies only, by
// app/web/tests/benchmark/trainScorer.benchmark.ts. Generated: do not edit by hand; run the script again.

import type { Feature } from '../../utils/linkScorer.util.ts';

export const BASE_SCORER = {
  version: 'base-v1',
  features: ["bias","share","values","named","names_key","role","same_system"] as readonly Feature[],
  weights: [3.218391,0.972476,-1.742934,4.611581,-0.473616,-1.39319,3.877721],
  /** The Hessian at the fit: how firmly the synthetic companies hold each weight, the prior an organisation's labels move. */
  precision: [[25.576859,111.847725,94.631614,1.021752,0.972218,24.545107,1.008105],[111.847725,515.620321,439.821044,6.193121,5.857496,105.654604,4.399611],[94.631614,439.821044,375.651019,5.491468,5.190087,89.140146,3.71677],[1.021752,6.193121,5.491468,1.031752,0.972218,0,0.014056],[0.972218,5.857496,5.190087,0.972218,0.982218,0,0.01357],[24.545107,105.654604,89.140146,0,0,24.555107,0.994049],[1.008105,4.399611,3.71677,0.014056,0.01357,0.994049,1.018105]],
  fittedOn: {"harrowgate clean":{"true":10,"wrong":0},"harrowgate legacy":{"true":22,"wrong":1},"brackenridge clean":{"true":13,"wrong":0},"brackenridge legacy":{"true":28,"wrong":0},"40 generated training companies":{"true":160,"wrong":68}},
  heldOut: {"company":"tarnwick clean","true":6,"wrong":4,"scorer":{"examples":10,"brier":0.155189,"logLoss":0.700209,"bins":[{"from":0.1,"to":0.2,"examples":1,"meanPredicted":0.13017177498854898,"meanObserved":0},{"from":0.2,"to":0.3,"examples":1,"meanPredicted":0.20269037184704497,"meanObserved":0},{"from":0.4,"to":0.5,"examples":2,"meanPredicted":0.4595165293990302,"meanObserved":0.5},{"from":0.9,"to":1,"examples":6,"meanPredicted":0.985853278298305,"meanObserved":0.8333333333333334}]},"d408":{"examples":10,"brier":0.363144,"logLoss":1.299825,"bins":[{"from":0.9,"to":1,"examples":10,"meanPredicted":0.9574300000000001,"meanObserved":0.6}]}},
} as const;
