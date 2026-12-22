// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import { featureWords, bugWords, type FeatureSummary } from './feature-summary.ts';

export function FeatureMeters({ counts: c }: { counts: FeatureSummary }): ReactNode {
  const pct = c?.total && !c.unknown ? (100 * c.completed) / c.total : undefined;
  const open = c ? c.major + c.minor + c.unclassified : 0;
  return (
    <>
      <div className="feature-row">
        <div className="bar-title">Features</div>
        <span>{featureWords(c)}</span>
        {pct !== undefined ? (
          <div
            className="bar"
            data-pending="no"
            role="meter"
            aria-label="Classified features completed"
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
        <div className="bar-title">Bugs · open</div>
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
