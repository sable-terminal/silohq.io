// D424: a link's own values in words, beside the object it reaches.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { linkValueText, linkValueWords } from '../src/views/explorer/linkValues.view.ts';

describe('a link\'s own values in words (D424)', () => {
  test('each value as people read it, once for each record joining the two', () => {
    const share = { apiName: 'share', displayName: 'Share', dataType: 'integer' };
    assert.equal(linkValueWords([share], [{ share: 70 }]), 'Share 70');
    assert.equal(linkValueWords([share], [{ share: 70 }, { share: 30 }]), 'Share 70; Share 30');
    assert.equal(linkValueWords([share, { apiName: 'role', displayName: 'Role', dataType: 'string' }], [{ share: 1250, role: 'lead' }]), 'Share 1,250, Role lead');
    assert.equal(linkValueText(120.456, 'money'), '120.46');
    assert.equal(linkValueText(null, 'integer'), 'none');
    assert.equal(linkValueText(true, 'boolean'), 'yes');
  });
});
