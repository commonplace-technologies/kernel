// The house theme follows the OS unless the reader picks light or dark in
// the reference's settings (data-theme), as the house tokens expect.
document.documentElement.classList.add('theme-auto');

// "On this page" marks the section being read: the last heading listed
// there whose top has scrolled above the upper third of the window.
(function markSectionInView() {
    const links = [...document.querySelectorAll('.tsd-page-navigation a[href^="#"]')];
    const sections = links
        .map((link) => ({ link, target: document.getElementById(decodeURIComponent(link.hash.slice(1))) }))
        .filter((s) => s.target);
    if (sections.length === 0) return;
    let pending = false;
    const update = () => {
        pending = false;
        // The generator keeps the page hidden until its own script has run.
        if (sections[0].target.offsetParent === null) return;
        const line = window.innerHeight / 3;
        let current = sections[0];
        for (const s of sections) {
            if (s.target.getBoundingClientRect().top <= line) current = s;
        }
        for (const s of sections) s.link.classList.toggle('house-in-view', s === current);
    };
    const schedule = () => {
        if (!pending) {
            pending = true;
            requestAnimationFrame(update);
        }
    };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('load', schedule);
    setTimeout(schedule, 250);
    update();
})();
