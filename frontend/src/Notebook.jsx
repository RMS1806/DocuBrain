import Marble from './Marble';
import { bookTitle } from './lib';
import { PALETTES, recipe } from './marble/recipes';

/** The spine: the darkest ink of the sheet, so a label always reads against it. */
const brightness = (hex) => parseInt(hex.slice(1, 3), 16) + 2 * parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5), 16);
const cloth = (name) => PALETTES[recipe(name).palette].reduce((a, b) => brightness(b) < brightness(a) ? b : a);
const isWet = (status) => status === 'pending' || status === 'processing';

/** Label type, as a share of the cover's width: smaller when a long word has to fit on one line. */
const labelSize = (title) => Math.min(9, Math.max(5.5, 86 / Math.max(...title.split(/\s+/).map(w => w.length))));

/** The front board of a document's notebook: its own marbled paper, a cloth spine, a label. */
export const Board = ({ name, status = 'ready' }) => {
  const title = bookTitle(name);
  return (
    <span className="absolute inset-0 block overflow-hidden rounded-l-[4px] rounded-r-xl bg-line [container-type:inline-size]">
      {status !== 'failed' && <Marble seed={name} state={isWet(status) ? 'wet' : 'still'} drift={isWet(status) ? 1 : 0} className="absolute inset-0 h-full w-full" />}
      <span className="absolute inset-y-0 left-0 w-[9%] shadow-[1px_0_3px_rgb(23_26_61/.35)]" style={{ backgroundColor: status === 'failed' ? '#9aa1c4' : cloth(name) }} />
      <span className="label absolute left-[18%] right-[9%] top-[13%] flex min-h-[32%] items-center justify-center px-[7cqw] py-[9cqw] text-center">
        <span className="line-clamp-3 font-display font-semibold leading-[1.25] [overflow-wrap:anywhere]" style={{ fontSize: `${labelSize(title)}cqw` }}>{title}</span>
      </span>
    </span>
  );
};

/** A closed notebook. Inside a `.book-lift` control it opens a crack on hover. */
export const Notebook = ({ name, status, className = '' }) => (
  <span className={`book block ${className}`}>
    <span className="book-block" />
    <span className="book-front"><Board name={name} status={status} /></span>
  </span>
);

/** The same paper as a small chip, to recognise a document by in lists and answers. */
export const Swatch = ({ name, className = 'h-6 w-5' }) => (
  <span className={`relative block shrink-0 overflow-hidden rounded-l-[2px] rounded-r-[4px] ${className}`}>
    <Marble seed={name} className="absolute inset-0 h-full w-full" />
    <span className="absolute inset-y-0 left-0 w-[16%]" style={{ backgroundColor: cloth(name) }} />
  </span>
);
