const { guardFormula } = require('../../src/utils/csv');

describe('guardFormula', () => {
  test.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx', '=HYPERLINK("http://x","y")'])(
    'keeps %j as plain text',
    (text) => {
      expect(guardFormula(text)).toBe(`'${text}`);
    }
  );

  test.each(['42', 'Carbon dioxide', '', 'a=b'])(
    'leaves %j unchanged',
    (text) => {
      expect(guardFormula(text)).toBe(text);
    }
  );
});
