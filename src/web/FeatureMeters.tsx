// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import {
  bugWords,
  featureFace,
  featuresCountable,
  featureWords,
  type FeatureSummary,
} from './feature-summary.ts';

export function FeatureMeters({ counts: c }: { counts: FeatureSummary }): ReactNode {
  // A full bar would say finished while a ticket still waits to be sorted.
  const pct =
    c && featuresCountable(c)
      ? Math.min(c.unknown ? 99 : 100, (100 * c.completed) / c.total)
      : undefined;
  const open = c ? c.major + c.minor + c.unclassified : 0;
  return (
    <>
      <div className="feature-row">
        <div className="bar-title">Features</div>
        <span
          title={
            featureWords(c) +
            (c?.unknown
              ? '\nNot sorted yet: no label says whether it is a feature, a bug or something else, so it is not counted.'
              : '')
          }
        >
          {featureFace(c)}
        </span>
        {pct !== undefined ? (
          <div
            className="bar"
            data-pending="no"
            role="meter"
            aria-label="Features done"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-valuetext={featureWords(c)}
          >
            <span data-tone="completed" style={{ width: pct + '%' }} />
          </div>
        ) : null}
      </div>
      <div className="feature-row">
        <div className="bar-title">Open bugs</div>
        <span>{bugWords(c)}</span>
        <div className="bar" data-pending={c ? 'no' : 'yes'} aria-hidden="true">
          {c && open > 0 ? (
            <>
              {c.major > 0 ? (
                <span data-tone="major" style={{ width: (100 * c.major) / open + '%' }} />
              ) : null}
              {c.minor > 0 ? (
                <span data-tone="merged" style={{ width: (100 * c.minor) / open + '%' }} />
              ) : null}
              {c.unclassified > 0 ? (
                <span
                  data-tone="unclassified"
                  style={{ width: (100 * c.unclassified) / open + '%' }}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}
