import { describe, expect, it } from 'vitest';
import {
  parseAlphaVantage,
  parseCoinGecko,
  parseErApi,
  parseFmarket,
  parsePnj,
  parseSjc,
  parseStooq,
  parseTcbs,
  parseVcb,
  parseVndirect,
  parseVps,
  parseYahoo,
  SourceError,
  type Wanted,
} from '@/src/prices/sources';

/** Response bodies shaped like each source's, with made-up numbers. */
const w = (code: string, quote = 'VND', symbol = code, unit: string | null = null): Wanted => ({ code, symbol, quote, unit });
const rows = (f: { commodity: string; onDate: string; price: { toFixed(): string } }[]) => f.map((x) => [x.commodity, x.onDate, x.price.toFixed()]);

describe('price source parsers', () => {
  it('Vietcombank: transfer buying rate, M/D/YYYY date', () => {
    const body = `<ExrateList><DateTime>12/4/2026 9:32:13 AM</DateTime>
      <Exrate CurrencyCode="EUR" CurrencyName="EURO" Buy="27,000.00" Transfer="27,100.50" Sell="28,000.00" />
      <Exrate CurrencyCode="USD" CurrencyName="US DOLLAR" Buy="25,100.00" Transfer="25,130.00" Sell="25,500.00" /></ExrateList>`;
    expect(rows(parseVcb(body, ['USD', 'EUR', 'JPY']))).toEqual([['USD', '2026-12-04', '25130'], ['EUR', '2026-12-04', '27100.5']]);
    expect(() => parseVcb('<html>blocked</html>', ['USD'])).toThrow(SourceError);
  });

  it('open.er-api: VND per currency through the USD table', () => {
    const body = JSON.stringify({ result: 'success', time_last_update_unix: 1796342552, rates: { USD: 1, VND: 25200, EUR: 0.9 } });
    expect(rows(parseErApi(body, ['USD', 'EUR']))).toEqual([['USD', '2026-12-04', '25200'], ['EUR', '2026-12-04', '28000']]);
  });

  it('VPS: last price in thousand VND, reference price before the first trade', () => {
    const body = JSON.stringify([{ sym: 'FPT', lastPrice: 46.25, r: 45.6 }, { sym: 'E1VFVN30', lastPrice: 0, r: 25.1 }]);
    expect(rows(parseVps(body, [w('FPT'), w('E1VFVN30')], '2026-12-04'))).toEqual([['FPT', '2026-12-04', '46250'], ['E1VFVN30', '2026-12-04', '25100']]);
  });

  it('VNDirect and TCBS', () => {
    expect(rows(parseVndirect(JSON.stringify({ data: [{ code: 'FPT', date: '2026-12-03', close: 46.1 }] }), w('FPT')))).toEqual([['FPT', '2026-12-03', '46100']]);
    expect(rows(parseTcbs(JSON.stringify({ data: [{ close: 45000, tradingDate: '2026-12-02T00:00:00.000Z' }, { close: 46100, tradingDate: '2026-12-03T00:00:00.000Z' }] }), w('FPT')))).toEqual([['FPT', '2026-12-03', '46100']]);
    expect(() => parseTcbs('<!DOCTYPE html>Just a moment', w('FPT'))).toThrow(SourceError);
  });

  it('Yahoo: trading day at the exchange; refuses another currency', () => {
    const meta = { currency: 'USD', regularMarketPrice: 346.85, regularMarketTime: 1796331601, gmtoffset: -18000 };
    expect(rows(parseYahoo(JSON.stringify({ chart: { result: [{ meta }] } }), w('AAPL', 'USD')))).toEqual([['AAPL', '2026-12-03', '346.85']]);
    expect(() => parseYahoo(JSON.stringify({ chart: { result: [{ meta: { ...meta, currency: 'EUR' } }] } }), w('AAPL', 'USD'))).toThrow(SourceError);
  });

  it('Stooq and Alpha Vantage', () => {
    expect(rows(parseStooq('Symbol,Date,Time,Open,High,Low,Close,Volume\nAAPL.US,2026-12-03,22:00:09,340,350,339,346.85,100\n', w('AAPL', 'USD')))).toEqual([['AAPL', '2026-12-03', '346.85']]);
    expect(() => parseStooq('Symbol,Date,Time,Open,High,Low,Close,Volume\nAAPL.US,N/D,N/D,N/D,N/D,N/D,N/D,N/D\n', w('AAPL', 'USD'))).toThrow(SourceError);
    expect(rows(parseAlphaVantage(JSON.stringify({ 'Global Quote': { '05. price': '346.8500', '07. latest trading day': '2026-12-03' } }), w('AAPL', 'USD')))).toEqual([['AAPL', '2026-12-03', '346.85']]);
  });

  it('Fmarket: NAV by short name', () => {
    const body = JSON.stringify({ data: { rows: [{ shortName: 'DCDS', code: 'VFMVF1', nav: 87646.68 }] } });
    expect(rows(parseFmarket(body, w('DCDS'), '2026-12-04'))).toEqual([['DCDS', '2026-12-04', '87646.68']]);
  });

  it('gold: SJC per lượng, PNJ in thousand VND per chỉ; a commodity in chỉ gets a tenth', () => {
    const sjc = JSON.stringify({ success: true, data: [{ TypeName: 'Vàng SJC 1L, 10L, 1KG', BranchName: 'Hồ Chí Minh', BuyValue: 133500000, SellValue: 137500000 }] });
    expect(rows(parseSjc(sjc, [w('SJC', 'VND', 'SJC')], '2026-12-04'))).toEqual([['SJC', '2026-12-04', '133500000']]);
    const pnj = JSON.stringify({ data: [{ masp: 'SJC', giamua: 13350, giaban: 13750 }, { masp: 'N24K', giamua: 12900, giaban: 13400 }] });
    expect(rows(parsePnj(pnj, [w('SJC', 'VND', 'SJC'), w('NHAN', 'VND', 'N24K', 'chỉ')], '2026-12-04'))).toEqual([
      ['SJC', '2026-12-04', '133500000'],
      ['NHAN', '2026-12-04', '12900000'],
    ]);
  });

  it('CoinGecko: by coin id, in the quote currency', () => {
    const body = JSON.stringify({ bitcoin: { usd: 51935, last_updated_at: 1796352006 } });
    expect(rows(parseCoinGecko(body, [w('BTC', 'USD', 'bitcoin')]))).toEqual([['BTC', '2026-12-04', '51935']]);
    expect(() => parseCoinGecko('{}', [w('BTC', 'USD', 'bitcoin')])).toThrow(SourceError);
  });

  it('rejects zero and malformed prices', () => {
    expect(() => parseVps(JSON.stringify([{ sym: 'FPT', lastPrice: 0, r: 0 }]), [w('FPT')], '2026-12-04')).toThrow(SourceError);
  });
});
