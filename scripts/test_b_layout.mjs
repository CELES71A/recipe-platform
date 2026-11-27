/**
 * Check three viewport sizes and save six screenshots. Requires Node 22+, Chrome and the full local dataset.
 * node scripts/test_b_layout.mjs --base http://127.0.0.1:8766 --output-dir data/b4-rerun
 */
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {withChrome} from '../tests/ui/chrome-cdp.mjs';

const {values} = parseArgs({options:{
  base:{type:'string', default:'http://127.0.0.1:8000'}, 'output-dir':{type:'string',default:'docs/member_b'},
}});
const site = new URL(values.base);
assert(['127.0.0.1','localhost','[::1]'].includes(site.hostname), 'Use a local server');
const output = values['output-dir'];
const shots = 'b4_screenshots';
const dessert = 'Low-Fat Berry Blue Frozen Dessert';
const viewports = [[1440,900,'desktop'], [390,844,'mobile'], [320,844,'narrow']];
const report = {base:site.href, recipe:38, query:{q:'berry',category_id:1,min_rating:4.5}, views:[], edgeCases:[]};

function installProbe() {
  const $ = s => document.querySelector(s);
  const visible = e => e?.checkVisibility() === true;
  const rect = e => {
    const {x,y,width,height} = e.getBoundingClientRect();
    return {x,y,width,height,right:x+width,bottom:y+height};
  };
  function click(element) {
    if (typeof element === 'string') element = $(element);
    if (!visible(element) || element.disabled) throw new Error('Cannot click ' + (element?.id || element));
    element.click();
  }
  function set(key, value) {
    const input = $('#search-form').elements[key];
    input.value = value;
    input.dispatchEvent(new Event('input', {bubbles:true}));
    input.dispatchEvent(new Event('change', {bubbles:true}));
  }
  function search(name) {
    for (const key of ['category_id','min_rating','max_minutes']) set(key,'');
    set('q',name);
    $('#search-form').requestSubmit();
  }
  function card(name) {
    return [...document.querySelectorAll('#recipes .card')].find(card => card.querySelector('h3').textContent === name);
  }
  function open(card) {
    card.scrollIntoView({block:'center',behavior:'instant'});
    card.focus({preventScroll:true});
    window.triggerB4 = {card,y:scrollY};
    click(card);
  }
  function layout() {
    const dialog = $('#detail-dialog'), close = $('#close-detail');
    return {width:innerWidth, contentWidth:document.documentElement.clientWidth, docWidth:document.documentElement.scrollWidth, pageScroll:scrollY,
      searchSubmit:rect($('#search-form button[type=submit]')), pager:rect($('#search-pager')),
      buttons:['#previous','#page-label','#next'].map(s => rect($(s))),
      dialog:dialog.open ? rect(dialog) : null, close:dialog.open ? rect(close) : null,
      horizontalDetailOverflow:dialog.open ? $('#detail-body').scrollWidth - $('#detail-body').clientWidth : 0};
  }
  window.b4 = {$,visible,rect,click,set,search,card,open,layout};
}

await mkdir(join(output,shots), {recursive:true});
await withChrome(async c => {
  const run = expr => c.evaluate(expr);
  const key = async (name, code) => {
    for (const type of ['keyDown','keyUp']) await c.call('Input.dispatchKeyEvent', {
      type, key:name, code:name, windowsVirtualKeyCode:code, text:name === 'Enter' && type === 'keyDown' ? '\r':'',
    });
  };
  async function until(test, message) {
    for (let i = 0; i < 220; i++) {
      if (await run(test)) return;
      await delay(75);
    }
    throw new Error(message + ' | ' + test);
  }
  const ready = () => until("b4.$('#recipes').getAttribute('aria-busy') === 'false' && b4.$('#recipes h3')", 'Recipe listing did not load');
  const detailReady = title => until("b4.$('#detail-dialog').open && b4.$('#detail-title').textContent === " + JSON.stringify(title) +
    " && b4.$('#detail-body').getAttribute('aria-busy') === 'false' && b4.$('#detail-body ol li')", 'Detail did not load');
  async function capture(label, key, view) {
    if (label === 'narrow') return;
    await run('document.fonts.ready.then(() => true)');
    // Slow image hosts should not block screenshots.
    await run(`(async () => {
      const inView = [...document.images].filter(img => {
        const r = img.getBoundingClientRect(); return r.height && r.top < innerHeight && r.bottom > 0;
      });
      await Promise.race([Promise.allSettled(inView.map(img=>img.decode())), new Promise(r=>setTimeout(r,3000))]);
      return true;
    })()`);
    const path = shots + '/' + label + '-' + key + '.png';
    const png = await c.call('Page.captureScreenshot', {format:'png', fromSurface:true, captureBeyondViewport:false});
    await writeFile(join(output,path),Buffer.from(png.data, 'base64'));
    view.screenshots.push(path);
  }
  async function closeAndRestore(withEscape = false) {
    if (withEscape) await key('Escape',27);
    else await run("b4.click('#close-detail')");
    await until("!b4.$('#detail-dialog').open && document.activeElement === triggerB4.card", 'Focus did not return to the originating card');
    const drift = await run("Math.abs(scrollY - triggerB4.y)");
    assert(drift <= 2, 'Background scroll drift on close: ' + drift);
    return drift;
  }
  report.browser = (await c.call('Browser.getVersion')).product;
  for (const [width,height,label] of viewports) {
    const view = {width,height,screenshots:[]};
    await c.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width < 600});
    await c.call('Page.navigate',{url:site.href});
    await until("document.querySelector('#filter-toggle') && document.querySelector('#stats')?.textContent", 'Missing B4 UI');
    await run('(' + installProbe.toString() + ')()');
    await ready();
    if (width < 600) {
      assert.equal(await run("b4.$('#filter-toggle').getAttribute('aria-expanded')"), 'false');
      await run("b4.click('#filter-toggle')");
    }
    assert(await run("b4.visible(b4.$('#search-options'))"));
    await run("b4.set('q','berry'); b4.set('category_id','1'); b4.set('min_rating','4.5'); scrollTo({top:0,behavior:'instant'})");
    assert.equal(await run("b4.$('[name=category_id]').selectedOptions[0].textContent"),'Frozen Desserts');
    view.home = await run('b4.layout()');
    assert(view.home.docWidth <= view.home.contentWidth + 1, 'Home horizontal overflow');
    assert(view.home.searchSubmit.y >= 0 && view.home.searchSubmit.bottom <= height);
    assert(await run(`(() => {
      const e=b4.$('#search-form button[type=submit]'), r=b4.rect(e);
      return !e.disabled && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })()`),'Search button is obstructed in the first viewport');
    await capture(label,'home',view);
    if (width < 600) {
      await run("b4.click('#filter-toggle')");
      assert.equal(await run("b4.$('#filter-toggle').getAttribute('aria-expanded')"), 'false');
      assert(await run("b4.visible(b4.$('#search-form button[type=submit], #search-form button.primary'))"));
    }
    await run("b4.$('[name=q]').focus()");
    await key('Enter',13);
    await until("b4.$('#result-count').textContent.includes('26') && b4.$('#recipes').getAttribute('aria-busy') === 'false'", 'Search with panel closed / Enter');
    await run("b4.click('#next')");
    await until("b4.$('#page-label').textContent.includes('2') && document.querySelectorAll('#recipes .card').length === 2", 'Expected last two results on page 2');
    await run("b4.$('#search-pager').scrollIntoView({block:'end',behavior:'instant'})");
    assert(await run("b4.$('#next').disabled && !b4.$('#previous').disabled"));
    view.results = await run('b4.layout()');
    assert(view.results.docWidth <= view.results.contentWidth + 1, 'Results horizontal overflow');
    assert(view.results.pager.x >= 0 && view.results.pager.right <= width + 1);
    // A text range gives one rectangle per line, independent of button padding.
    assert(await run(`[...document.querySelectorAll('#search-pager > *')].every(e => {
      const range = document.createRange(); range.selectNodeContents(e); return range.getClientRects().length === 1;
    })`), 'Pager text wraps at ' + width);
    await capture(label,'results',view);
    await run("b4.click('#previous')");
    await until("b4.$('#page-label').textContent.includes('1') && !!b4.card(" + JSON.stringify(dessert) + ")", 'First result page');
    await run('b4.open(b4.card(' + JSON.stringify(dessert) + '))');
    await detailReady(dessert);
    view.detail = await run('b4.layout()');
    assert(view.detail.dialog.x >= 0 && view.detail.dialog.right <= width + 1);
    assert(view.detail.horizontalDetailOverflow <= 1);
    await capture(label,'detail',view);
    const scroll = await run("b4.$('#detail-body').scrollTop = 550; b4.$('#detail-body').scrollTop");
    assert(scroll > 100, 'Detail body cannot scroll');
    const {x,y,right,bottom} = (await run('b4.layout()')).close;
    assert(x >= 0 && right <= width && y >= 0 && bottom <= height, 'Close button scrolled out of the viewport');
    const focus = await run("document.activeElement.id");
    await key('Tab',9);
    const focusStyle = await run(`(() => {const e=document.activeElement,s=getComputedStyle(e);
      return {withinDialog:!!e.closest('#detail-dialog'), visible:e.matches(':focus-visible'), outline:s.outlineStyle,width:s.outlineWidth};
    })()`);
    assert(focusStyle.withinDialog && focusStyle.visible && focusStyle.outline !== 'none');
    view.keyboard = {onOpen:focus, ...focusStyle};
    view.closeAfterScroll = {bodyScroll:scroll, returnedScrollDifference:await closeAndRestore()};
    report.views.push(view);
  }
  // Capture the screenshots before simulating network failures.
  await run("b4.search('Best Blackbottom Pie')");
  await ready();
  await until("!!b4.card('Best Blackbottom Pie')", 'Missing no-image fixture');
  const placeholder = await run("b4.card('Best Blackbottom Pie').querySelector('.placeholder')?.textContent");
  assert(placeholder, 'Source with no photo lacks a card placeholder');
  await run("b4.open(b4.card('Best Blackbottom Pie'))");
  await detailReady('Best Blackbottom Pie');
  assert.equal(await run("b4.$('#detail-body .placeholder')?.textContent"),placeholder);
  await closeAndRestore();
  report.edgeCases.push({id:43,test:'missing image, same card/detail placeholder',placeholder});

  await c.call('Network.enable');
  await c.call('Network.setCacheDisabled',{cacheDisabled:true});
  await c.call('Network.setBlockedURLs',{urls:['*img.sndimg.com/*']});
  await run("b4.search('Biryani')");
  await ready();
  await until("!!b4.card('Biryani')", 'Missing Biryani');
  await run("b4.card('Biryani').scrollIntoView({block:'center',behavior:'instant'})");
  await until("b4.card('Biryani').querySelector('.placeholder')", 'Broken card image lacks a placeholder');
  await c.call('Network.setBlockedURLs',{urls:['*img.sndimg.com/*',site.origin + '/api/v1/recipes/39']});
  await run("b4.open(b4.card('Biryani'))");
  await until("b4.visible(b4.$('#detail-retry'))", 'Detail failed but retry action is missing');
  await c.call('Network.setBlockedURLs',{urls:['*img.sndimg.com/*']});
  await run("b4.click('#detail-retry')");
  await detailReady('Biryani');
  await until("b4.$('#detail-body .placeholder')", 'Broken detail image lacks a placeholder');
  assert.equal(await run("b4.$('#detail-body .placeholder').textContent"),placeholder);
  const unknown = await run("Array.from(document.querySelectorAll('#detail-body ul li')).filter(item=>item.textContent.includes('用量未知')).length");
  assert.equal(unknown,25);
  await closeAndRestore();
  report.edgeCases.push({id:39,test:'detail retry, failed image, missing quantities',unknown});
  await c.call('Network.setBlockedURLs',{urls:[]});
  await run("b4.click('#ingredient-nav'); b4.$('#ingredient-query').value='blueberries'; b4.$('#ingredient-form').requestSubmit()");
  const option = "Array.from(document.querySelectorAll('#ingredient-options label')).find(e=>e.textContent==='blueberries')";
  await until(option, 'Blueberries option missing in ingredient search');
  await run(option + ".querySelector('input').click(); b4.click('#ingredient-match-submit')");
  await until("b4.$('#ingredient-matches .ingredient-detail')", 'Ingredient match yielded no recipe');
  const matchTitle = await run("b4.$('#ingredient-matches h3').textContent");
  await run("b4.open(b4.$('#ingredient-matches .ingredient-detail'))");
  await detailReady(matchTitle);
  const drift = await closeAndRestore(true);
  assert.equal(await run("b4.$('#ingredient-selected-count').textContent"),'1');
  report.edgeCases.push({test:'ingredient entry restores focus, scroll and selection on Escape',matchTitle,returnedScrollDifference:drift});
  report.finishedAt = new Date().toISOString();
  await writeFile(join(output,'b4_browser.json'), JSON.stringify(report,null,2) + '\n');
  console.log('Passed. Six viewport PNGs and b4_browser.json written under ' + output);
});
