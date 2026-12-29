/*!
 * 연말·새해 테마 (2026 연말 ~ 2027 새해) — 익주.xyz
 * - 상단 배너(닫기 가능) + body.yearend-theme 클래스 + 은은한 눈송이·금빛 반짝이.
 * - index.html / duty.html 의 "연말·새해 테마" 주석 블록에서만 불러옵니다.
 * - 새해가 지나면 각 HTML의 주석 블록(두 줄)만 지우면 원래 디자인 그대로 돌아갑니다.
 * - 배너의 ×를 눌러 닫은 뒤 다시 보고 싶으면 주소 뒤에 ?yearend=show 를 붙여 여세요.
 * - 근무표 데이터·로직(isDec2026 등)은 전혀 건드리지 않습니다.
 */
(function () {
  'use strict';

  var BANNER_KEY = 'yearend2026-banner-dismissed';
  var reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  /* ---------- 1. 상단 배너 ---------- */
  function addBanner() {
    if (!document.body) return;
    // 주소 뒤에 ?yearend=show 를 붙여 열면 닫았던 배너가 다시 보입니다.
    var forceShow = /[?&]yearend=show(?:&|$)/.test(window.location.search);
    if (forceShow) {
      try { localStorage.removeItem(BANNER_KEY); } catch (e) {}
    } else {
      try {
        if (localStorage.getItem(BANNER_KEY) === '1') return;
      } catch (e) {}
    }

    var host = document.querySelector('.container');
    var banner = document.createElement('div');
    banner.className = 'yearend-banner';
    banner.setAttribute('role', 'status');

    var text = document.createElement('span');
    text.className = 'yearend-banner-text';
    text.textContent = '✨ 2026년 한 해 수고 많으셨습니다 · 2027년 새해 복 많이 받으세요! 🎉';

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'yearend-banner-close';
    close.setAttribute('aria-label', '연말·새해 배너 닫기');
    close.title = '배너 닫기';
    close.textContent = '×';
    close.addEventListener('click', function () {
      banner.parentNode.removeChild(banner);
      try { localStorage.setItem(BANNER_KEY, '1'); } catch (e) {}
    });

    banner.appendChild(text);
    banner.appendChild(close);
    if (host) host.insertBefore(banner, host.firstChild);
    else document.body.insertBefore(banner, document.body.firstChild);
  }

  /* ---------- 2. 페이지 포인트 클래스 ---------- */
  function addAccentClass() {
    document.body.classList.add('yearend-theme');
  }

  /* ---------- 3. 눈송이·금빛 반짝이 ---------- */
  function startSnow() {
    if (reduceQuery && reduceQuery.matches) return;

    var canvas = document.createElement('canvas');
    canvas.id = 'yearend-snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    var W = 0, H = 0, DPR = 1, flakes = [], rafId = 0, running = false, last = 0, clock = 0;
    var GOLD = '214,164,74';

    function rand(a, b) { return a + Math.random() * (b - a); }

    function makeFlake(initial) {
      var gold = Math.random() < 0.38;
      return {
        x: Math.random() * W,
        y: initial ? Math.random() * H : -10,
        r: gold ? rand(1.1, 2.4) : rand(1.4, 3.1),
        vy: gold ? rand(0.10, 0.35) : rand(0.22, 0.62),
        drift: rand(-0.22, 0.22),
        phase: Math.random() * Math.PI * 2,
        twinkle: rand(0.8, 2.2),
        alpha: gold ? rand(0.34, 0.62) : rand(0.62, 0.9),
        gold: gold
      };
    }

    function resize() {
      DPR = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.round(W * DPR);
      canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      var target = Math.max(12, Math.min(28, Math.round((W * H) / 52000)));
      while (flakes.length < target) flakes.push(makeFlake(true));
      if (flakes.length > target) flakes.length = target;
    }

    function drawFrame(dt) {
      var k = dt / 16.67;
      if (dt) clock += dt;
      ctx.clearRect(0, 0, W, H);
      for (var i = 0; i < flakes.length; i++) {
        var f = flakes[i];
        if (dt) {
          f.y += f.vy * k;
          f.x += (f.drift + Math.sin(clock / 1200 + f.phase) * 0.16) * k;
          if (f.y > H + 8) { f.y = -8; f.x = Math.random() * W; }
          if (f.x < -8) f.x = W + 8;
          else if (f.x > W + 8) f.x = -8;
        }
        var tw = 0.78 + 0.22 * Math.sin(clock / 1000 * f.twinkle + f.phase);
        var a = f.alpha * tw;
        if (f.gold) {
          ctx.save();
          ctx.translate(f.x, f.y);
          ctx.globalAlpha = a;
          ctx.fillStyle = 'rgb(' + GOLD + ')';
          var s = f.r * 2.1;
          ctx.beginPath();
          ctx.moveTo(0, -s);
          ctx.quadraticCurveTo(0, 0, s, 0);
          ctx.quadraticCurveTo(0, 0, 0, s);
          ctx.quadraticCurveTo(0, 0, -s, 0);
          ctx.quadraticCurveTo(0, 0, 0, -s);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.globalAlpha = a;
          ctx.fillStyle = '#fffdf7';
          ctx.shadowColor = 'rgba(214,164,74,.45)';
          ctx.shadowBlur = 4;
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.globalAlpha = a * 0.7;
          ctx.strokeStyle = 'rgb(205,160,80)';
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    function loop(now) {
      if (!running) return;
      var dt = last ? Math.min(50, now - last) : 16.67;
      last = now;
      drawFrame(dt);
      rafId = requestAnimationFrame(loop);
    }

    function start() {
      if (running) return;
      running = true;
      last = 0;
      rafId = requestAnimationFrame(loop);
    }

    function stop() {
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stop();
      else start();
    });

    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        resize();
        if (!running) drawFrame(0);
      }, 150);
    });

    if (reduceQuery && reduceQuery.addEventListener) {
      reduceQuery.addEventListener('change', function () {
        if (reduceQuery.matches) {
          stop();
          if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        }
      });
    }

    resize();
    start();
  }

  function init() {
    addAccentClass();
    addBanner();
    startSnow();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
