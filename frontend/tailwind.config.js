/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink:   { DEFAULT: '#171a3d', soft: '#4a4f78', faint: '#6a6f94' },
        line:  '#d5daea',
        wash:  '#f1f3fa',
        good:  '#0a6f66',
        bad:   { DEFAULT: '#a8201a', wash: '#fdecea' },
        // Each section of the app sets these four (see .tone-* in index.css).
        tone:  { DEFAULT: 'var(--tone)', on: 'var(--tone-on)', wash: 'var(--tone-wash)', deep: 'var(--tone-deep)' },
      },
      fontFamily: {
        display: ['Besley', 'Georgia', 'serif'],
        sans: ['Atkinson', 'system-ui', 'sans-serif'],
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.23, 1, 0.32, 1)',
        'in-out': 'cubic-bezier(0.77, 0, 0.175, 1)',
        page: 'cubic-bezier(0.32, 0.72, 0, 1)',
      },
      // Lifted paper, lit from above. Tinted with ink rather than black.
      boxShadow: {
        paper: '0 1px 2px rgb(23 26 61 / .10), 0 8px 20px -6px rgb(23 26 61 / .18)',
        lifted: '0 2px 4px rgb(23 26 61 / .10), 0 28px 60px -16px rgb(23 26 61 / .40)',
      },
    },
  },
  plugins: [],
};
