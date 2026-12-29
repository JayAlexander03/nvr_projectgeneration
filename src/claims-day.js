// The day new claims are counted back from: that of the last good copy of the claims, or today before the first one. "The last
// 90 days" are then the same days in Recent staking, in closeness and on the Companies page.
'use strict';

const CLAIMS_DAY = `(SELECT (coalesce(max(finished_at), now()) AT TIME ZONE 'UTC')::date FROM meta.sync_run WHERE source_code = 'blm_claims_open' AND status IN ('ok', 'warning'))`;

module.exports = { CLAIMS_DAY };
