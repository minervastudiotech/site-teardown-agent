(function () {
  'use strict';
  // Based on the score card built by Shelled AI (share 00805ee1-16b3-4469-bf08-56c6099d6de1).
  // Changes after Shelled: external file for CSP, A-F grade mapping, legend-consistent rounding,
  // weights-sum guard, textContent rendering, print button listener.
  var GRADES = ['A', 'B', 'C', 'D', 'F'];
  var sampleData = {
    site: 'example.com', score: 55, grade: 'F', verdict: '55/100. example.com: no meta description, no valid JSON-LD, no llms.txt.',
    categories: [
      { name: 'Speed', weight: 20, score: 100, grade: 'A', note: 'TTFB 4 ms, load 4 ms, 2.5 KB, 2 requests.' },
      { name: 'Metadata', weight: 15, score: 35, grade: 'F', note: 'Meta description missing; no Open Graph tags.' },
      { name: 'Structured data', weight: 15, score: 0, grade: 'F', note: 'No JSON-LD blocks.' },
      { name: 'Discovery', weight: 15, score: 22, grade: 'F', note: 'robots.txt 404; sitemap 404.' },
      { name: 'AI crawlability', weight: 25, score: 72, grade: 'C', note: 'llms.txt missing; no h1.' },
      { name: 'Mobile', weight: 10, score: 87, grade: 'B', note: 'viewport sets device-width.' }
    ],
    fixes: [
      'Add business data tags so Google and AI assistants know who you are and what you offer.',
      'Add an llms.txt file so AI assistants can read and recommend you.',
      'Write a one-line page summary so search results show a clear pitch for you.'
    ],
    audited_at: '2026-12-19T05:00:00.000Z'
  };
  var $ = function (id) { return document.getElementById(id); };
  var sampleLink = $('sample-link');
  var report = $('report');
  var emptyState = $('empty-state');
  var errorMessage = $('error-message');

  function encode(data) {
    var bytes = new TextEncoder().encode(JSON.stringify(data));
    var binary = ''; for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decode(value) {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('bad encoding');
    var base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    var binary = atob(base64); var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }
  function num(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
    return null;
  }
  function valid(data) {
    return !!data && typeof data === 'object' && typeof data.site === 'string' && data.site.trim() !== '' &&
      num(data.score) !== null && num(data.score) >= 0 && num(data.score) <= 100 &&
      typeof data.verdict === 'string' &&
      Array.isArray(data.categories) && data.categories.length > 0 && data.categories.length <= 20 &&
      data.categories.every(function (c) { return c && typeof c.name === 'string' && num(c.weight) !== null && num(c.score) !== null; }) &&
      (data.fixes === undefined || Array.isArray(data.fixes));
  }
  // Same scale as engine letterGrade: 90 A, 80 B, 70 C, 60 D, else F.
  function gradeForScore(score) {
    if (score >= 90) return 'A';
    if (score >= 80) return 'B';
    if (score >= 70) return 'C';
    if (score >= 60) return 'D';
    return 'F';
  }
  // Keep plain A-F. Map "B+"/"B-" to the base letter. Anything else comes from the score.
  function mapGrade(grade, score) {
    var g = typeof grade === 'string' ? grade.trim().toUpperCase() : '';
    if (GRADES.indexOf(g) !== -1) return g;
    if (/^[ABCDF][+-]$/.test(g)) return g.charAt(0);
    return gradeForScore(score);
  }
  // Same formatting as the report legend: two decimals, trailing zeros trimmed.
  function trim(n) {
    return String(Math.round(n * 100) / 100);
  }
  function formatDate(value) {
    if (typeof value !== 'string' || !value) return 'Audit complete';
    var d = new Date(value);
    if (isNaN(d.getTime())) return 'Audited ' + value.slice(0, 40);
    return 'Audited ' + d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
  function showMessage(message) {
    report.hidden = true; emptyState.hidden = false; errorMessage.hidden = !message; errorMessage.textContent = message || '';
  }
  function cell(tag, text, cls) {
    var node = document.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function render(data) {
    emptyState.hidden = true; report.hidden = false;
    var score = Math.round(num(data.score));
    var grade = mapGrade(data.grade, score);
    $('report-title').textContent = data.site;
    var scoreNode = $('score'); scoreNode.textContent = String(score);
    scoreNode.appendChild(cell('small', '/100'));
    scoreNode.setAttribute('aria-label', 'Overall score ' + score + ' out of 100');
    $('grade').textContent = grade; $('grade').setAttribute('aria-label', 'Overall grade ' + grade);
    $('verdict').textContent = data.verdict;
    $('audit-date').textContent = formatDate(data.audited_at);
    $('report-meta').textContent = data.categories.length + ' categories reviewed';

    var rows = $('category-rows'); rows.textContent = '';
    var points = 0; var weights = 0;
    data.categories.forEach(function (category) {
      var weight = num(category.weight); var catScore = num(category.score);
      var contribution = weight * catScore / 100;
      points += contribution; weights += weight;
      var tr = document.createElement('tr');
      var head = document.createElement('th'); head.scope = 'row';
      head.appendChild(cell('span', category.name, 'category-name'));
      head.appendChild(cell('span', typeof category.note === 'string' ? category.note : '', 'category-note'));
      tr.appendChild(head);
      tr.appendChild(cell('td', trim(weight) + '%'));
      tr.appendChild(cell('td', trim(catScore)));
      tr.appendChild(cell('td', mapGrade(category.grade, catScore), 'grade-pill'));
      tr.appendChild(cell('td', trim(contribution), 'points'));
      rows.appendChild(tr);
    });
    var weightsOk = Math.abs(weights - 100) < 0.001;
    $('total-weight').textContent = trim(weights) + '%';
    $('total-points').textContent = trim(points);
    $('total-label').textContent = 'Total ' + trim(points) + ' → rounded ' + Math.round(points);
    var warning = $('weights-warning');
    var messages = [];
    if (!weightsOk) messages.push('Weights add up to ' + trim(weights) + '%, not 100%, so the points are not a weighted average.');
    if (Math.round(points) !== score && weightsOk) messages.push('The rounded total (' + Math.round(points) + ') does not match the headline score (' + score + ').');
    warning.hidden = messages.length === 0;
    warning.textContent = messages.join(' ');
    $('total').textContent = 'Total · ' + trim(points) + ' → ' + Math.round(points) + '/100';

    var fixes = $('fix-list'); fixes.textContent = '';
    (data.fixes || []).filter(function (f) { return typeof f === 'string' && f.trim(); }).slice(0, 3).forEach(function (fix) {
      var li = document.createElement('li'); li.className = 'fix';
      li.appendChild(cell('p', fix, 'fix-text'));
      fixes.appendChild(li);
    });
  }
  function load() {
    var raw = location.hash.indexOf('#d=') === 0 ? location.hash.slice(3) : '';
    if (!raw) { showMessage(location.hash && location.hash !== '#' ? 'This score card link could not be read. Please request a fresh link from Site Teardown Agent.' : ''); return; }
    try {
      var data = decode(raw);
      if (!valid(data)) throw new Error('The score card data is incomplete.');
      render(data);
    } catch (error) {
      showMessage('This score card link could not be read. Please request a fresh link from Site Teardown Agent.');
    }
  }

  sampleLink.href = '#d=' + encode(sampleData);
  $('copy-button').addEventListener('click', function () {
    var button = this; var status = $('copy-status'); button.disabled = true;
    function done(message) { status.textContent = message; button.disabled = false; setTimeout(function () { status.textContent = ''; }, 3500); }
    if (!navigator.clipboard) { done('Copy is unavailable here. Copy the URL from your address bar.'); return; }
    navigator.clipboard.writeText(location.href).then(function () { done('Link copied to clipboard.'); }).catch(function () { done('Copy was blocked. Copy the URL from your address bar.'); });
  });
  var printButton = $('print-button');
  if (printButton) printButton.addEventListener('click', function () { window.print(); });
  window.addEventListener('hashchange', load); load();
})();
