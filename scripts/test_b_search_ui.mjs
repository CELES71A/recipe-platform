/**
 * Test search and pagination in Chrome against the full local dataset. Requires Node 22+.
 * node scripts/test_b_search_ui.mjs --base http://127.0.0.1:8766 --output data/b3-browser-rerun.json
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { withChrome } from '../tests/ui/chrome-cdp.mjs';

const { values } = parseArgs({ options: {
  base: { type: 'string', default: 'http://127.0.0.1:8000' },
  output: { type: 'string' },
  help: { type: 'boolean' },
} });
if (values.help) {
  console.log('Node 22+ and Chrome. Run node scripts/test_b_search_ui.mjs --base http://127.0.0.1:8766 [--output file.json]. Set CHROME_BIN if needed.');
  process.exit(0);
}
const site = new URL(values.base);
assert(['127.0.0.1', 'localhost', '[::1]'].includes(site.hostname), 'Use your running local recipe server');
async function installChecks() {
  const el = selector => document.querySelector(selector);
  const form = el('#search-form');
  const field = form.elements.q;
  const events = [], results = [];
  const visible = element => element?.checkVisibility() === true;
  const cardNames = () => Array.from(document.querySelectorAll('#recipes .card h3'), card => card.textContent);
  const check = (value, message) => { if (!value) throw new Error(message); };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  async function until(predicate, message) {
    for (let i = 0; i < 400; ++i) {
      if (predicate()) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error(message);
  }
  await until(() => visible(el('#search-retry')), 'Initial list failure offered no retry');
  check(!cardNames().length && el('#result-count').textContent.includes('失败'), 'Initial list failure did not clear results');
  click('#search-retry');
  await until(() => cardNames().length && !visible(el('#search-retry')), 'Initial retry failed');
  passed('initial list failure and retry', {cards:cardNames().length, message:el('#result-count').textContent});
  const nativeFetch = window.fetch.bind(window);
  let nextRule;
  function intercept({q, page, fail = false, hold = false}) {
    let release;
    const gate = hold ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
    nextRule = {q, page, fail, gate};
    return release;
  }
  window.fetch = async (resource, init) => {
    const url = new URL(resource instanceof Request ? resource.url : resource, location.href);
    if (url.pathname !== '/api/v1/recipes' || url.origin !== location.origin) return nativeFetch(resource, init);
    const q = url.searchParams.get('q') || '', page = Number(url.searchParams.get('page') || 1);
    let rule;
    if (q === nextRule?.q && page === nextRule.page) { rule = nextRule; nextRule = undefined; }
    const event = {q, page, params: [...url.searchParams.entries()].sort()};
    events.push(event);
    if (rule?.fail) {
      await rule.gate;
      event.delivered = true;
      throw new TypeError('B3 simulated network failure');
    }
    const response = await nativeFetch(resource, init);
    const data = await response.clone().json();
    check(response.ok, 'Unexpected real API error, ' + url);
    Object.assign(event, {names:data.items.map(item => item.name), total:data.total, size:data.page_size});
    if (rule) await rule.gate;
    event.delivered = true;
    return response;
  };
  function draft(q) {
    field.focus();
    field.value = q;
    field.dispatchEvent(new Event('input', {bubbles:true}));
  }
  function submit(q) { draft(q); form.requestSubmit(); }
  function click(id) {
    const button = el(id);
    check(visible(button) && !button.disabled, 'Inaccessible action ' + id);
    button.click();
  }
  function state() {
    return {names:cardNames(), status:el('#result-count').textContent, page:el('#page-label').textContent,
      retry:visible(el('#search-retry')), draft:field.value, draftNote:visible(el('#search-draft-note')),
      previousDisabled:el('#previous').disabled, nextDisabled:el('#next').disabled};
  }
  async function rendered(event, q, page) {
    check(event?.q === q && event?.page === page, 'Unexpected request; expected ' + q + ', page ' + page);
    await until(() => event.delivered && same(cardNames(),event.names) && !visible(el('#search-retry')) &&
      el('#recipes').getAttribute('aria-busy') === 'false' &&
      (event.total === 0 || el('#page-label').textContent ===
        `第 ${page.toLocaleString('zh-CN')} 页 / 共 ${Math.ceil(event.total / event.size).toLocaleString('zh-CN')} 页`) &&
      (event.total === 0 ? /没有|无结果|未找到/.test(el('#result-count').textContent) :
        el('#result-count').textContent.replaceAll(',', '').includes(String(event.total))),
      'DOM did not render ' + q + ', page ' + page);
    return event;
  }
  function passed(name, evidence) { results.push({name, ...evidence}); }
  async function draftPage() {
    submit('chicken');
    const first = await rendered(events.at(-1), 'chicken', 1);
    check(el('#previous').disabled && !el('#next').disabled, 'First-page boundary');
    const n = events.length;
    const selects = ['category_id', 'max_minutes', 'min_rating', 'sort'];
    for (const key of selects) {
      const select = form.elements[key], original = select.value;
      const alternative = Array.from(select.options).find(option => option.value !== original);
      check(alternative, 'No selectable alternatives for ' + key);
      select.value = alternative.value;
      select.dispatchEvent(new Event('change', {bubbles:true}));
      check(events.length === n && visible(el('#search-draft-note')), 'Changing ' + key + ' implicitly searched or lacked a notice');
      select.value = original;
      select.dispatchEvent(new Event('change', {bubbles:true}));
      check(events.length === n && !visible(el('#search-draft-note')), 'Restoring ' + key + ' should clear the draft notice');
    }
    passed('filter edits and reversions do not search', {fields:selects, additionalRequests:events.length - n});
    draft('pasta');
    check(events.length === n && visible(el('#search-draft-note')) &&
      el('#search-draft-note').textContent.includes('尚未应用'), 'Draft unexpectedly searched or lacked a notice');
    draft('chicken');
    check(!visible(el('#search-draft-note')) && events.length === n, 'Restoring the committed value left a draft note or searched');
    draft('pasta');
    click('#next');
    const second = await rendered(events.at(-1), 'chicken', 2);
    check(field.value === 'pasta' && visible(el('#search-draft-note')), 'Paging erased or submitted the draft');
    passed('unsubmitted draft survives pagination', {submitted:first.q, draft:field.value, page:second.page, firstCard:second.names[0]});
    field.focus();
  }
  async function afterEnter() {
    const fresh = await rendered(events.at(-1), 'pasta', 1);
    check(!visible(el('#search-draft-note')), 'Submitted form is still marked as draft');
    passed('Enter submits draft and resets page', {query:fresh.q, page:fresh.page, total:fresh.total});
  }
  async function outOfOrder(fail) {
    const release = intercept({q:'chicken', page:1, hold:true, fail});
    submit('chicken');
    const old = events.at(-1);
    submit('pasta');
    await rendered(events.at(-1), 'pasta', 1);
    const before = state();
    release();
    await until(() => old.delivered, 'Delayed request never reached the application');
    // Wait for the older response handler before checking that the newer results still show.
    await new Promise(r => setTimeout(r, 150));
    check(same(before,state()), 'A stale response replaced newer results or changed the controls');
    passed('late ' + (fail ? 'failure' : 'success') + ' ignored', {late:old.q, displayed:'pasta', firstCard:before.names[0]});
  }
  async function retrySearch() {
    const release = intercept({q:'chicken', page:1, fail:true, hold:true});
    submit('chicken');
    const failed = events.at(-1);
    const loading = el('#result-count').textContent;
    check(loading === '正在搜索 chicken…' && el('#recipes').getAttribute('aria-busy') === 'true' && !cardNames().length,
      'New search failed to signal loading or clear prior cards');
    release();
    await until(() => visible(el('#search-retry')), 'Search offered no retry');
    check(!cardNames().length, 'Old cards still visible after a new search failed');
    check(!visible(el('#browse .pager')) || (el('#previous').disabled && el('#next').disabled), 'Failure allows paging');
    const message = el('#result-count').textContent;
    check(message.includes('搜索 chicken 失败') && el('#search-retry').textContent === '重试', 'Search failure feedback');
    draft('pasta');
    click('#search-retry');
    const retry = await rendered(events.at(-1), 'chicken', 1);
    check(same(retry.params,failed.params) && field.value === 'pasta' && visible(el('#search-draft-note')),
      'Retry used draft parameters or discarded the draft');
    passed('failed search clears cards and retries original conditions', {loading, failureMessage:message, draft:field.value, retry:retry.params});
  }
  async function retryPage() {
    const previous = state();
    const release = intercept({q:'chicken', page:2, fail:true, hold:true});
    click('#next');
    const failed = events.at(-1);
    check(el('#recipes').getAttribute('aria-busy') === 'true' && same(cardNames(),previous.names), 'Page load hid prior cards or lacked a busy indication');
    release();
    await until(() => visible(el('#search-retry')), 'Failed page offered no retry');
    const failedState = state();
    check(failedState.status.includes('第 2 页加载失败，当前仍显示第 1 页') && el('#search-retry').textContent === '重试第 2 页', 'Page failure feedback');
    check(same(failedState.names,previous.names) && failedState.page === previous.page, 'Failed page hid or relabeled the last successful page');
    click('#search-retry');
    const retry = await rendered(events.at(-1), 'chicken', 2);
    check(same(retry.params,failed.params), 'Page retry used different parameters');
    passed('failed pagination preserves current page and retries target', {failureMessage:failedState.status, retainedPage:previous.page, retainedCards:previous.names.length, retryPage:retry.page});
  }
  async function boundaries() {
    const absent = 'zzzbnomatchfoodqueryzz';
    submit(absent);
    await rendered(events.at(-1), absent, 1);
    check(!cardNames().length && !visible(el('#search-retry')), 'Zero results presented as a failure');
    check(!visible(el('#browse .pager')) || (el('#previous').disabled && el('#next').disabled), 'Zero results allow paging');
    passed('zero matches', {query:absent, message:el('#result-count').textContent});
    submit('Biryani');
    let last = await rendered(events.at(-1), 'Biryani', 1);
    const pages = Math.ceil(last.total / last.size);
    check(pages > 1 && pages <= 10 && el('#previous').disabled, 'Full-data Biryani first-page fixture changed');
    for (let page = 2; page <= pages; page++) {
      click('#next');
      last = await rendered(events.at(-1), 'Biryani', page);
    }
    check(el('#next').disabled && !el('#previous').disabled, 'Last-page boundary');
    check(cardNames().length === last.total - last.size * (pages - 1), 'Last page has the wrong number of cards');
    passed('first and last page boundaries', {query:last.q, total:last.total, pages, lastPageCards:last.names.length});
    form.elements.max_minutes.value = '30';
    form.requestSubmit();
    const quick = await rendered(events.at(-1), 'Biryani', 1);
    check(quick.total === 8 && el('#previous').disabled && el('#next').disabled, 'Duration filter should reset to its only page');
    form.elements.max_minutes.value = '';
    form.elements.min_rating.value = '5';
    form.requestSubmit();
    const rated = await rendered(events.at(-1), 'Biryani', 1);
    check(rated.total === 32 && !el('#next').disabled, 'Rating filter should have two pages');
    form.elements.min_rating.value = '';
    passed('page count follows submitted duration and rating filters', {quick:quick.total, rated:rated.total});
  }
  async function sharedDetail() {
    const name = 'Low-Fat Berry Blue Frozen Dessert';
    const readDetail = async () => {
      await until(() => el('#detail-dialog').open && el('#detail h1')?.textContent === name, 'Detail did not open');
      const rows = selector => Array.from(document.querySelectorAll(selector), e => e.textContent);
      const view = {ingredients:rows('#detail ul li'), steps:rows('#detail ol li')};
      click('#close-detail');
      return view;
    };
    submit(name);
    await rendered(events.at(-1), name, 1);
    click('#recipes .card');
    const ordinary = await readDetail();
    click('#ingredient-nav');
    for (const ingredient of ['blueberries', 'granulated sugar', 'vanilla yogurt', 'lemon juice']) {
      el('#ingredient-query').value = ingredient;
      el('#ingredient-form').requestSubmit();
      const exact = () => Array.from(document.querySelectorAll('#ingredient-options label')).find(label => label.textContent === ingredient);
      await until(() => el('#ingredient-options').getAttribute('aria-busy') === 'false', 'Ingredient lookup failed');
      while (!exact() && !el('#ingredient-next').disabled) {
        click('#ingredient-next');
        await until(() => el('#ingredient-options').getAttribute('aria-busy') === 'false', 'Ingredient page failed');
      }
      check(exact(), 'Ingredient option not found: ' + ingredient);
      exact().querySelector('input').click();
    }
    click('#ingredient-match-submit');
    const card = '#ingredient-matches [data-recipe-id="38"]';
    await until(() => el(card), 'Ingredient search did not return recipe 38');
    click(card + ' .ingredient-detail');
    const matched = await readDetail();
    check(same(ordinary,matched) && matched.ingredients.length === 4 && matched.steps.length === 9, 'Shared detail differs');
    check(visible(el('#ingredient-search')) && visible(el(card)) && el('#ingredient-selected-count').textContent === '4',
      'Ingredient search lost selections or results after closing detail');
    passed('ordinary search and ingredient match open the same detail', {id:38, recipeName:name, ingredients:matched.ingredients.length,
      steps:matched.steps.length, selectedAfterClose:4});
  }
  window.b3 = {draftPage, afterEnter, outOfOrder, retrySearch, retryPage, boundaries, sharedDetail, results};
}

function failFirstList() {
  const original = window.fetch;
  window.fetch = async function(resource, init) {
    const url = new URL(resource instanceof Request ? resource.url : resource, location.href);
    if (url.origin === location.origin && url.pathname === '/api/v1/recipes') {
      window.fetch = original;
      throw new TypeError('B3 simulated initial list failure');
    }
    return original.call(window, resource, init);
  };
}

await withChrome(async client => {
  await client.call('Page.enable');
  await client.call('Page.addScriptToEvaluateOnNewDocument', {source:'(' + failFirstList.toString() + ')()'});
  await client.call('Page.navigate', {url:site.href});
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) {
    ready = await client.evaluate("!!document.querySelector('#search-form')");
    if (!ready) await delay(100);
  }
  assert(ready, 'Homepage did not load');
  await client.evaluate('(' + installChecks.toString() + ')()');
  await client.evaluate('b3.draftPage()');
  for (const type of ['keyDown', 'keyUp']) {
    await client.call('Input.dispatchKeyEvent', {type, key:'Enter', code:'Enter',
      windowsVirtualKeyCode:13, text:type === 'keyDown' ? '\r' : ''});
  }
  for (const test of ['afterEnter()', 'outOfOrder(false)', 'outOfOrder(true)', 'retrySearch()', 'retryPage()', 'boundaries()', 'sharedDetail()']) {
    await client.evaluate('b3.' + test);
  }
  const report = {verifiedAt:new Date().toISOString(), browser:(await client.call('Browser.getVersion')).product,
    base:site.href,
    method:'Real browser, local HTTP responses. Only designated list requests are delayed or failed in this tab.',
    checks:await client.evaluate('b3.results')};
  const json = JSON.stringify(report, null, 2) + '\n';
  if (values.output) {
    const dest = resolve(values.output);
    await mkdir(dirname(dest), {recursive:true});
    await writeFile(dest, json);
  }
  process.stdout.write(json);
});
