const wrapper = document.getElementById('board-wrapper');
const track = document.getElementById('board-scrollbar');
const thumb = track?.querySelector('.board-scrollbar-thumb');

if (wrapper && track && thumb) {
  let dragging = false;

  function sync() {
    const maximum = Math.max(0, wrapper.scrollWidth - wrapper.clientWidth);
    const trackWidth = track.clientWidth;
    const ratio = wrapper.scrollWidth > 0 ? Math.min(1, wrapper.clientWidth / wrapper.scrollWidth) : 1;
    const thumbWidth = Math.min(trackWidth, Math.max(32, trackWidth * ratio));
    const travel = Math.max(0, trackWidth - thumbWidth);
    const progress = maximum > 0 ? Math.min(1, Math.max(0, wrapper.scrollLeft / maximum)) : 0;
    thumb.style.width = `${thumbWidth}px`;
    thumb.style.transform = `translateX(${progress * travel}px)`;
    track.setAttribute('aria-valuemax', String(Math.round(maximum)));
    track.setAttribute('aria-valuenow', String(Math.round(progress * maximum)));
  }

  function scrollTo(clientX) {
    const bounds = track.getBoundingClientRect();
    const travel = Math.max(1, bounds.width - thumb.offsetWidth);
    const progress = Math.min(1, Math.max(0, (clientX - bounds.left - thumb.offsetWidth / 2) / travel));
    wrapper.scrollLeft = progress * (wrapper.scrollWidth - wrapper.clientWidth);
  }

  track.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    track.setPointerCapture(event.pointerId);
    scrollTo(event.clientX);
  });
  track.addEventListener('pointermove', event => {
    if (dragging) scrollTo(event.clientX);
  });
  const stopDragging = event => {
    dragging = false;
    if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
  };
  track.addEventListener('pointerup', stopDragging);
  track.addEventListener('pointercancel', stopDragging);
  track.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      wrapper.scrollBy({ left: event.key === 'ArrowLeft' ? -80 : 80, behavior: 'smooth' });
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      wrapper.scrollLeft = event.key === 'Home' ? 0 : wrapper.scrollWidth;
    }
  });
  wrapper.addEventListener('scroll', sync, { passive: true });
  window.addEventListener('resize', sync);
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null;
  resizeObserver?.observe(wrapper);
  resizeObserver?.observe(track);
  resizeObserver?.observe(document.getElementById('board'));
  new MutationObserver(sync).observe(wrapper, { subtree: true, childList: true });
  sync();
}
