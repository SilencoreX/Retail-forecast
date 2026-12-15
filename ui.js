/* Stockcast – loader and scroll effects. */
(function () {
  'use strict';
  const root = document.documentElement;
  const loader = document.getElementById('loader');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const seen = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add('in'); seen.unobserve(e.target); }
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  function reveal() {
    document.querySelectorAll('.reveal:not(.in)').forEach(function (el) { seen.observe(el); });
  }

  function busy(text) {
    document.getElementById('loaderText').textContent = text;
    loader.style.animation = 'none';
    loader.classList.remove('done');
  }
  function done() {
    loader.classList.add('done');
    root.classList.add('ready');
    reveal();
  }

  const bar = document.getElementById('progress');
  function onScroll() {
    const max = root.scrollHeight - innerHeight;
    bar.style.transform = 'scaleX(' + (max > 0 ? scrollY / max : 0) + ')';
    root.classList.toggle('scrolled', scrollY > 8);
  }
  addEventListener('scroll', onScroll, { passive: true });

  // install as an app; the service worker also lets it open without internet
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(function () {});
  const install = document.getElementById('installBtn');
  let prompt = null;
  addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); prompt = e; install.hidden = false; });
  addEventListener('appinstalled', function () { install.hidden = true; });
  install.addEventListener('click', function () { if (prompt) { prompt.prompt(); prompt = null; install.hidden = true; } });

  window.UI = { reveal: reveal, busy: busy, done: done };
})();
