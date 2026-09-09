import { describe, it, expect } from 'vitest';
import {
  parseRateLimit, createBudget, budgetSpent,
  secondsToNextQuarter, secondsToMidnightUTC,
} from './strava.js';

const headers = (obj) => new Headers(obj);

describe('parseRateLimit', () => {
  it('returns null when Strava sent no usage headers', () => {
    expect(parseRateLimit(headers({}))).toBe(null);
  });

  it('reads the 15-minute and daily windows out of one header pair', () => {
    const rl = parseRateLimit(headers({
      'x-ratelimit-limit': '200,2000',
      'x-ratelimit-usage': '30,500',
    }));

    expect(rl.shortRemaining).toBe(170);
    expect(rl.dailyRemaining).toBe(1500);
  });

  it('takes the tighter of the overall and read-only budgets', () => {
    // Plenty of overall budget left, but the read budget is nearly gone —
    // every call we make is a read, so the read budget is the binding one.
    const rl = parseRateLimit(headers({
      'x-ratelimit-limit': '200,2000',
      'x-ratelimit-usage': '30,500',
      'x-readratelimit-limit': '100,1000',
      'x-readratelimit-usage': '98,600',
    }));

    expect(rl.shortRemaining).toBe(2);
    expect(rl.dailyRemaining).toBe(400);
  });
});

describe('budget', () => {
  it('is not spent before any call', () => {
    expect(budgetSpent(createBudget())).toBe(false);
  });

  it('stops at the per-call work limit', () => {
    const budget = createBudget({ maxCalls: 3 });
    budget.calls = 3;

    expect(budgetSpent(budget)).toBe(true);
    expect(budget.reason).toBe('calls');
    // Hitting our own work limit is not rate limiting: no wait is implied.
    expect(budget.retryAfter).toBe(null);
  });

  it('stops while the reserve is still untouched, before Strava says no', () => {
    const budget = createBudget({ maxCalls: 100, reserve: 10 });
    budget.shortRemaining = 10;

    expect(budgetSpent(budget)).toBe(true);
    expect(budget.reason).toBe('short');
    expect(budget.retryAfter).toBeGreaterThan(0);
  });

  it('treats the daily limit as the more severe one', () => {
    const budget = createBudget({ reserve: 10 });
    budget.shortRemaining = 5;
    budget.dailyRemaining = 5;

    expect(budgetSpent(budget)).toBe(true);
    expect(budget.reason).toBe('daily');
    // Long enough that the client pauses rather than sitting on a timer.
    expect(budget.retryAfter).toBeGreaterThan(15 * 60);
  });

  it('keeps going while there is headroom above the reserve', () => {
    const budget = createBudget({ maxCalls: 100, reserve: 10 });
    budget.shortRemaining = 50;
    budget.dailyRemaining = 900;

    expect(budgetSpent(budget)).toBe(false);
  });
});

describe('window resets', () => {
  it('counts down to the next quarter hour', () => {
    expect(secondsToNextQuarter(new Date('2026-09-02T10:07:00Z'))).toBe(8 * 60);
    expect(secondsToNextQuarter(new Date('2026-09-02T10:44:30Z'))).toBe(30);
  });

  it('counts down to midnight UTC', () => {
    expect(secondsToMidnightUTC(new Date('2026-09-02T23:00:00Z'))).toBe(3600);
  });
});
