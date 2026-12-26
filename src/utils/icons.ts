/**
 * Preloads all icon sets from local packages — no network requests ever made.
 * Both @iconify-json/lucide and @iconify-json/devicon-plain are bundled in the app.
 */
import type { CSSProperties } from "react";
import { addCollection as addIconifyCollection } from "@iconify/react";
import { recordHostIconPrefix } from "./hostIconPrefixes";
import lucideSubset from "virtual:lucide-subset";
import deviconPlainSubset from "virtual:devicon-plain-subset";

let loaded = false;

function addCollection(collection: { prefix: string; [k: string]: unknown }) {
  recordHostIconPrefix(collection.prefix);
  return addIconifyCollection(collection as never);
}

export function preloadIcons() {
  if (loaded) return;
  loaded = true;

  // Lucide — subset auto-generated at build time by vite-plugin-icon-subsets
  addCollection(lucideSubset as any);

  // Devicon plain subset — white icon on brand color background
  addCollection(deviconPlainSubset as any);

  addCollection({
    prefix: "simple-icons",
    icons: {
      cloudflare: {
        body: '<path fill="currentColor" d="M16.509 16.845c.147-.507.09-.971-.155-1.316c-.225-.316-.605-.499-1.062-.52l-8.66-.113a.16.16 0 0 1-.133-.07a.2.2 0 0 1-.02-.156a.24.24 0 0 1 .203-.156l8.736-.113c1.035-.049 2.16-.886 2.554-1.913l.499-1.302a.27.27 0 0 0 .014-.168a5.689 5.689 0 0 0-10.937-.584a2.58 2.58 0 0 0-1.794-.498a2.56 2.56 0 0 0-2.223 3.18A3.634 3.634 0 0 0 0 16.751q.002.264.035.527a.174.174 0 0 0 .17.148h15.98a.22.22 0 0 0 .204-.155zm2.757-5.564c-.077 0-.161 0-.239.011c-.056 0-.105.042-.127.098l-.337 1.174c-.148.507-.092.971.154 1.317c.225.316.605.498 1.062.52l1.844.113c.056 0 .105.026.133.07a.2.2 0 0 1 .021.156a.24.24 0 0 1-.204.156l-1.92.112c-1.042.049-2.159.887-2.553 1.914l-.141.358c-.028.072.021.142.099.142h6.597a.174.174 0 0 0 .17-.126a5 5 0 0 0 .175-1.28a4.74 4.74 0 0 0-4.734-4.727"/>',
      },
      termius: {
        body: '<path fill="currentColor" d="M17.812 19.381A6.194 6.194 0 0 0 24 13.193c0-1.7-.723-3.352-1.958-4.515a6.01 6.01 0 0 0-6.005-5.955a6 6 0 0 0-2.731.656a6 6 0 0 0-4.12-1.635a6.01 6.01 0 0 0-6 5.743A6.22 6.22 0 0 0 0 12.917a6.225 6.225 0 0 0 6.706 6.2a6.43 6.43 0 0 0 5.508 3.14a6.4 6.4 0 0 0 5.347-2.881q.126.005.25.005zm-5.598 1.242A4.79 4.79 0 0 1 7.9 17.888l-.267-.562l-.613.108a4.592 4.592 0 0 1-5.387-4.516A4.59 4.59 0 0 1 4.34 8.734l.506-.228l-.026-.555a4.377 4.377 0 0 1 4.367-4.574c1.297 0 2.512.566 3.347 1.56l.47.56l.609-.407a4.35 4.35 0 0 1 2.425-.734a4.38 4.38 0 0 1 4.364 4.632l-.025.416l.322.265a4.61 4.61 0 0 1 1.669 3.524a4.56 4.56 0 0 1-5.14 4.518l-.554-.071l-.267.49a4.76 4.76 0 0 1-4.192 2.493zm3.102-6.533l.016-.007c.212-.091.288-.171.288-.393v-.278c0-.244-.14-.401-.37-.401h-.013l-.046.01a4.5 4.5 0 0 1-1.502.272c-.48 0-.954-.09-1.409-.27l-.013-.005l-.052-.007c-.23 0-.37.157-.37.401v.278c0 .209.078.303.261.382l.02.009l.02.008a3.9 3.9 0 0 0 1.544.32c.525 0 1.071-.107 1.626-.319m-7.081-2.285c0-.224.116-.348.272-.38l1.501-.394l-1.505-.395c-.156-.041-.268-.164-.268-.38v-.473c0-.207.124-.296.266-.296q.07 0 .141.028l2.68.867c.203.068.315.231.315.455v.387c0 .224-.112.388-.316.456l-2.685.868a.4.4 0 0 1-.125.02c-.168 0-.276-.12-.276-.297z"/>',
      },
      mikrotik: {
        body: '<path fill="currentColor" d="M23.041 6.188a1.404 1.404 0 0 0-.218-.36c-.24-.296-.634-.586-1.14-.864l-4.052-2.22L13.576.519C13.074.243 12.61.065 12.22.013A1.772 1.772 0 0 0 12 0c-.432 0-.974.192-1.576.52L6.37 2.74 2.317 4.96c-.504.279-.9.569-1.14.867a1.59 1.59 0 0 0-.122.17 1.654 1.654 0 0 0-.096.19c-.15.348-.22.816-.22 1.368v8.887c0 .66.1 1.2.316 1.558.216.356.66.706 1.262 1.036l4.054 2.22 4.053 2.223c.504.276.966.456 1.36.506.145.02.291.02.436 0 .39-.05.852-.228 1.356-.506l8.107-4.443c.6-.33 1.046-.68 1.262-1.036.036-.06.068-.123.096-.188.15-.348.22-.818.22-1.37V7.556c0-.552-.07-1.02-.22-1.368zM7.233 16.618c0 .2-.218.33-.396.233l-1.45-.796a1.066 1.066 0 0 1-.552-.934v-4.296c0-.2.216-.33.394-.235l1.728.947a.53.53 0 0 1 .276.468v4.612zm11.934-1.497c0 .39-.213.748-.554.936l-1.45.794a.266.266 0 0 1-.394-.234v-5.692c0-.2-.217-.33-.395-.232l-2.62 1.434c-.34.187-.552.545-.552.934v5.646a.532.532 0 0 1-.278.468l-.41.224c-.32.176-.707.176-1.026 0l-.408-.224a.532.532 0 0 1-.278-.468v-5.646c0-.389-.212-.747-.552-.934L4.835 9.16v-.28c0-.388.212-.746.552-.934l.6-.328a1.064 1.064 0 0 1 1.022 0l4.48 2.452c.318.176.704.176 1.021 0l2.07-1.134a.266.266 0 0 0 0-.468L9.932 5.922a.266.266 0 0 1 0-.468l1.556-.852c.32-.176.707-.176 1.026 0l6.1 3.34c.342.188.554.547.553.936v6.243z"/>',
      },
      kalilinux: {
        body: '<path fill="currentColor" d="M12.778 5.943s-1.97-.13-5.327.92c-3.42 1.07-5.36 2.587-5.36 2.587s5.098-2.847 10.852-3.008zm7.351 3.095l.257-.017s-1.468-1.78-4.278-2.648c1.58.642 2.954 1.493 4.021 2.665m.42.74c.039-.068.166.217.263.337c.004.024.01.039-.045.027c-.005-.025-.013-.032-.013-.032s-.135-.08-.177-.137s-.049-.157-.028-.195m3.448 8.479s.312-3.578-5.31-4.403a18 18 0 0 0-2.524-.187c-4.506.06-4.67-5.197-1.275-5.462c1.407-.116 3.087.643 4.73 1.408c-.007.204.002.385.136.552s.648.35.813.445c.164.094.691.43 1.014.85c.07-.131.654-.512.654-.512s-.14.003-.465-.119c-.326-.122-.713-.49-.722-.511s-.015-.055.06-.07c.059-.049-.072-.207-.13-.265s-.445-.716-.454-.73c-.009-.016-.012-.031-.04-.05c-.085-.027-.46.04-.46.04s-.575-.283-.774-.893c.003.107-.099.224 0 .469c-.3-.127-.558-.344-.762-.88c-.12.305 0 .499 0 .499s-.707-.198-.82-.85c-.124.293 0 .469 0 .469s-1.153-.602-3.069-.61c-1.283-.118-1.55-2.374-1.43-2.754c0 0-1.85-.975-5.493-1.406c-3.642-.43-6.628-.065-6.628-.065s6.45-.31 11.617 1.783c.176.785.704 2.094.989 2.723c-.815.563-1.733 1.092-1.876 2.97s1.472 3.53 3.474 3.58c1.9.102 3.214.116 4.806.942c1.52.84 2.766 3.4 2.89 5.703c.132-1.709-.509-5.383-3.5-6.498c4.181.732 4.549 3.832 4.549 3.832M12.68 5.663l-.15-.485s-2.484-.441-5.822-.204S0 6.38 0 6.38s6.896-1.735 12.68-.717"/>',
      },
      nginx: {
        body: '<path fill="currentColor" d="M12 0L1.605 6v12L12 24l10.395-6V6zm6 16.59c0 .705-.646 1.29-1.529 1.29c-.631 0-1.351-.255-1.801-.81l-6-7.141v6.66c0 .721-.57 1.29-1.274 1.29H7.32c-.721 0-1.29-.6-1.29-1.29V7.41c0-.705.63-1.29 1.5-1.29c.646 0 1.38.255 1.83.81l5.97 7.141V7.41c0-.721.6-1.29 1.29-1.29h.075c.72 0 1.29.6 1.29 1.29v9.18z"/>',
      },
      mariadb: {
        body: '<path fill="currentColor" d="M23.157 4.412c-.676.284-.79.31-1.673.372-.65.045-.757.057-1.212.209-.75.246-1.395.75-2.02 1.59-.296.398-1.249 1.913-1.249 1.988 0 .057-.65.998-.915 1.32-.574.713-1.08 1.079-2.14 1.59-.77.36-1.224.524-4.102 1.477-1.073.353-2.133.738-2.367.864-.852.449-1.515 1.036-2.203 1.938-1.003 1.32-.972 1.313-3.042.947a12.264 12.264 0 00-.675-.063c-.644-.05-1.023.044-1.332.334L0 17.193l.177.088c.094.05.353.234.561.398.215.17.461.347.55.391.088.044.17.088.183.101.012.013-.089.17-.228.353-.435.581-.593.871-.574 1.048.019.164.032.17.43.17.517-.006.826-.056 1.261-.208.65-.233 2.058-.94 2.784-1.4.776-.5 1.717-.998 1.956-1.042.082-.02.354-.07.594-.114.58-.107 1.464-.095 2.587.05.108.013.373.045.6.064.227.025.43.057.454.076.026.012.474.037.998.056.934.026 1.104.007 1.3-.189.126-.133.385-.631.498-.985.209-.643.417-.921.366-.492-.113.966-.322 1.692-.713 2.411-.259.499-.663 1.092-.934 1.395-.322.347-.315.36.088.315.619-.063 1.471-.397 2.096-.82.827-.562 1.647-1.691 2.19-3.03.107-.27.22-.22.183.083-.013.094-.038.315-.057.498l-.031.328.353-.202c.833-.48 1.414-1.262 2.127-2.884.227-.518.877-2.922 1.073-3.976a9.64 9.64 0 01.271-1.042c.127-.429.196-.555.48-.858.183-.19.625-.555.978-.808.72-.505.953-.75 1.187-1.205.208-.417.284-1.13.132-1.357-.132-.202-.284-.196-.763.006Z"/>',
      },
      prometheus: {
        body: '<path fill="currentColor" d="M12 0C5.373 0 0 5.372 0 12c0 6.627 5.373 12 12 12s12-5.373 12-12c0-6.628-5.373-12-12-12m0 22.46c-1.885 0-3.414-1.26-3.414-2.814h6.828c0 1.553-1.528 2.813-3.414 2.813zm5.64-3.745H6.36v-2.046h11.28zm-.04-3.098H6.391q-.056-.064-.111-.13c-1.155-1.401-1.427-2.133-1.69-2.879c-.005-.025 1.4.287 2.395.511c0 0 .513.119 1.262.255c-.72-.843-1.147-1.915-1.147-3.01c0-2.406 1.845-4.508 1.18-6.207c.648.053 1.34 1.367 1.387 3.422c.689-.951.977-2.69.977-3.755c0-1.103.727-2.385 1.454-2.429c-.648 1.069.168 1.984.894 4.256c.272.854.237 2.29.447 3.201c.07-1.892.395-4.652 1.595-5.605c-.529 1.2.079 2.702.494 3.424c.671 1.164 1.078 2.047 1.078 3.716a4.64 4.64 0 0 1-1.11 2.996c.792-.149 1.34-.283 1.34-.283l2.573-.502s-.374 1.538-1.81 3.019z"/>',
      },
    },
    width: 24,
    height: 24,
  });

  // Custom icons — inline SVG, no package needed
  addCollection({
    prefix: "devicon",
    icons: {
      "proxmox-wordmark": {
        body: '<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" viewBox="0 34 512 444"><path d="M137.9 34.1c-10.5 0-19.7 1.9-28.5 5.7-8.6 3.8-16.2 8.9-22.9 15.6l170 186.4L426.1 55.3c-6.7-6.7-14.3-11.8-23.4-15.6-8.3-3.8-18-5.7-28-5.7-10.5 0-20.5 2.2-29.4 6.2-9.2 4-16.7 10-23.7 17l-65.2 72.2-66-72.2c-6.7-7-14.3-12.9-23.7-17-8.3-4-18.3-6.1-28.8-6.1M256.4 270l-170 186.7c6.7 6.5 14.3 11.8 22.9 15.6 8.9 3.8 18.1 5.7 28 5.7 11 0 20.5-2.4 29.4-6.2 9.4-4.3 17.5-10 24.2-17l65.5-72.2 65.4 72.2c6.7 7 14.3 12.7 23.4 17 8.9 3.8 18.6 6.2 29.4 6.2 10 0 19.7-1.9 28-5.7 9.2-3.8 16.7-9.2 23.4-15.6z" style="fill-rule:evenodd;clip-rule:evenodd"/><path d="M56 90.1c-10.8.3-21.3 2.4-30.7 6.5-9.7 4-18 9.7-25.3 16.7L129.8 256 0 398.5c7.3 7.3 15.6 12.9 25.3 17.2 9.4 4.3 19.9 6.2 30.7 6.7 11.6-.5 22.4-2.4 32.3-7.3q15-6.9 25.8-18.6l128-140.5-127.9-140.3c-7.8-7.5-16.2-13.7-26.1-18.6-10-4.6-20.5-6.7-32.1-7m399.7 0c-11.6.3-21.8 2.4-31.8 7-10 4.8-18.6 11-26.1 18.6L270.4 256l127.4 140.6q11.25 11.7 26.1 18.6c10 4.8 20.2 6.7 31.8 7.3 11.6-.5 21.5-2.4 31-6.7 10.2-4.3 18-10 25.3-17.2L382.5 256 512 113.3c-7.3-7-15.1-12.7-25.3-16.7-9.4-4.1-19.4-6.2-31-6.5" style="fill-rule:evenodd;clip-rule:evenodd;fill:#e57000"/></svg>',
      },
      "proxmox-plain": {
        body: '<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" viewBox="0 34 512 444"><path fill="currentColor" d="M137.9 34.1c-10.5 0-19.7 1.9-28.5 5.7-8.6 3.8-16.2 8.9-22.9 15.6l170 186.4L426.1 55.3c-6.7-6.7-14.3-11.8-23.4-15.6-8.3-3.8-18-5.7-28-5.7-10.5 0-20.5 2.2-29.4 6.2-9.2 4-16.7 10-23.7 17l-65.2 72.2-66-72.2c-6.7-7-14.3-12.9-23.7-17-8.3-4-18.3-6.1-28.8-6.1M256.4 270l-170 186.7c6.7 6.5 14.3 11.8 22.9 15.6 8.9 3.8 18.1 5.7 28 5.7 11 0 20.5-2.4 29.4-6.2 9.4-4.3 17.5-10 24.2-17l65.5-72.2 65.4 72.2c6.7 7 14.3 12.7 23.4 17 8.9 3.8 18.6 6.2 29.4 6.2 10 0 19.7-1.9 28-5.7 9.2-3.8 16.7-9.2 23.4-15.6z" style="fill-rule:evenodd;clip-rule:evenodd"/><path fill="currentColor" d="M56 90.1c-10.8.3-21.3 2.4-30.7 6.5-9.7 4-18 9.7-25.3 16.7L129.8 256 0 398.5c7.3 7.3 15.6 12.9 25.3 17.2 9.4 4.3 19.9 6.2 30.7 6.7 11.6-.5 22.4-2.4 32.3-7.3q15-6.9 25.8-18.6l128-140.5-127.9-140.3c-7.8-7.5-16.2-13.7-26.1-18.6-10-4.6-20.5-6.7-32.1-7m399.7 0c-11.6.3-21.8 2.4-31.8 7-10 4.8-18.6 11-26.1 18.6L270.4 256l127.4 140.6q11.25 11.7 26.1 18.6c10 4.8 20.2 6.7 31.8 7.3 11.6-.5 21.5-2.4 31-6.7 10.2-4.3 18-10 25.3-17.2L382.5 256 512 113.3c-7.3-7-15.1-12.7-25.3-16.7-9.4-4.1-19.4-6.2-31-6.5" style="fill-rule:evenodd;clip-rule:evenodd"/></svg>',
      },
    },
    width: 128,
    height: 128,
  });

  addCollection({
    prefix: "custom",
    icons: {
      mobaxterm: {
        width: 512,
        height: 496,
        body: '<path fill="#353535" d="M0 0h512v384h-41v2h-2v1h-1v1h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v1h-1v1h-2v2h-1v1h-1v1h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-1v1h-1v1h-1v2h-4v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v2h-2v2h-5v-2h-3v-2h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-1v-1h-1v-1h-2v-2h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1H0Z"/><path fill="#cccbcb" d="M0 0h512v384h-41v2h-2v1h-1v1h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v1h-1v1h-2v2h-1v1h-1v1h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-1v1h-1v1h-1v2h-4v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v2h-2v2h-5v-2h-3v-2h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-1v-1h-1v-1h-2v-2h-1v-1h-1v-1h-2v-1h2v-41h1v-1h1v-1h3v-2h1v-2h4v-2h2v-2h2v-2h2v-2h2v-2h2v-2h6v-4h3v-1h-1v-1h2v-2h4v-2h2v-2h2v-2h2v-2h1v-2h3v-2h4v-2h4v-2h2v-4h-2v-2h-2v-2h-3v-3h-1v-1h-3v-2h-2v-2h-2v-2h-1v-2h-2v-2h-4v-3h-1v-1h-3v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-3v-2h-2v-3h-1v-1h-2v-4h2v-2h2v-2h4v-2h2v-2h4v-2h2v-2h1v-2h3v-2h2v-2h2v-2h3v-1h1v-1h2v-2h2v-2h2v-2h4v-2h2v-2h2v-2h2v-2h2v-2h3v-2h3v-2h2v2h2v2h2v2h2v2h2v2h2v1h1v1h1v1h1v1h3v2h2v2h1v1h1v1h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v1h1v1h1v2h3v2h2v2h5v-2h2v-2h2v-2h4v-2h2v-2h2v-1h1v-1h1v-1h1v-1h3v-2h2v-2h2v-2h2v-2h4v-2h2v-2h2v-1h1v-1h1v-2h2v-2h3v-2h3v-2h2v-2h2v-2h3v-1h1v-1h3v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1V24H24v336h163v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1H0Z"/><path fill="#bffd03" d="M340 270h2v2h2v2h2v2h2v2h2v2h2v1h1v1h1v1h1v1h3v2h2v2h1v1h1v1h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v1h1v1h1v2h3v2h2v2h5v-2h2v-2h2v-2h4v-2h2v-2h2v-1h1v-1h1v-1h1v-1h3v-2h2v-2h2v-2h2v-2h4v-2h2v-2h2v-1h1v-1h1v-2h2v-2h3v-2h3v-2h2v-2h2v-2h3v-1h1v-1h3v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v2h2v2h2v2h2v2h2v44h-1v1h-1v1h-2v1h-1v1h-1v2h-2v1h-1v1h-2v1h-1v1h-1v1h-2v1h-1v1h-1v1h-2v2h-2v1h-1v1h-1v1h-1v1h-1v2h-2v1h-1v1h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v1h-1v1h-2v2h-1v1h-1v1h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-1v1h-1v1h-1v2h-4v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v2h-2v2h-5v-2h-3v-2h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-1v-1h-1v-1h-2v-2h-1v-1h-1v-1h-2v-1h2v-41h1v-1h1v-1h3v-2h1v-2h4v-2h2v-2h2v-2h2v-2h2v-2h2v-2h6v-4h3v-1h-1v-1h2v-2h4v-2h2v-2h2v-2h2v-2h1v-2h3v-2h4v-2h4v-2h2v-4h-2v-2h-2v-2h-3v-3h-1v-1h-3v-2h-2v-2h-2v-2h-1v-2h-2v-2h-4v-3h-1v-1h-3v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-3v-2h-2v-3h-1v-1h-2v-4h2v-2h2v-2h4v-2h2v-2h4v-2h2v-2h1v-2h3v-2h2v-2h2v-2h3v-1h1v-1h2v-2h2v-2h2v-2h4v-2h2v-2h2v-2h2v-2h2v-2h3v-2h3Z"/><path fill="#fd5d5b" d="M240 176h1v1h1v1h2v2h2v2h2v2h2v1h1v1h1v1h1v1h1v1h1v1h1v2h3v1h1v1h1v1h1v1h1v1h1v2h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v2h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v2h-2v2h-2v2h-2v2h-3v2h-3v2h-2v2h-2v2h-2v2h-3v2h-3v2h-2v2h-3v2h-2v2h-3v2h-2v2h-2v2h-4v2h-2v2h-2v2h-2v2h-2v2h-2v2h1v2h1v2h2v2h2v2h4v2h1v2h3v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h4v2h1v2h2v2h3v2h2v2h2v2h2v1h1v3h2v2h3v2h2v2h2v2h2v2h2v2h2v2h2v2h2v2h3v1h1v3h4v2h2v2h1v2h2v2h2v2h3v1h1v3h3v2h2v2h2v4h-2v2h-4v2h-4v2h-3v2h-1v2h-2v2h-2v2h-2v2h-4v2h-2v1h1v1h-3v4h-6v2h-2v2h-2v2h-2v2h-2v2h-2v2h-4v2h-1v2h-3v1h-1v1h-1v41h-3v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-2h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-1v-2h-4v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-3v-2h-1v-2h-4v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-47h2v-1h1v-1h1v-1h2v-2h2v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-2h2v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-2h2v-1h2v-1h1v-1h1v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2v-1h1Z"/><path fill="#619ffb" d="M399 135h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v2h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v2h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v2h1v1h1v1h1v1h1v42h-1v2h-1v2h-2v2h-3v2h-3v2h-2v2h-2v2h-3v2h-3v2h-2v2h-3v2h-1v2h-3v2h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h-3v1h-1v1h-3v2h-2v2h-2v2h-3v2h-3v2h-2v2h-1v1h-1v1h-2v2h-2v2h-4v2h-2v2h-2v2h-2v2h-3v1h-1v1h-1v1h-1v1h-2v2h-2v2h-4v2h-2v2h-2v2h-5v-2h-2v-2h-3v-2h-1v-1h-1v-1h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-1h-1v-1h-1v-2h-2v-2h-3v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v2h-3v2h-3v2h-2v2h-2v2h-2v2h-2v2h-4v2h-2v2h-2v2h-2v1h-1v1h-3v2h-2v2h-2v2h-3v2h-1v2h-2v2h-4v2h-2v2h-4v2h-2v2h-2v2h-2v-2h-2v-2h-3v-2h-2v-2h-1v-2h-4v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-3v-2h-1v-2h-4v-2h-2v-2h-2v-2h-1v-2h-1v-2h2v-2h2v-2h2v-2h2v-2h2v-2h4v-2h2v-2h2v-2h3v-2h2v-2h3v-2h2v-2h3v-2h3v-2h2v-2h2v-2h2v-2h3v-2h3v-2h2v-2h2v-2h2v-2h2v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-2h2v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2Z"/><path fill="#75c406" d="M494 321h2v43h-1v1h-1v1h-2v1h-1v1h-1v2h-2v1h-1v1h-2v1h-1v1h-1v1h-2v1h-1v1h-1v1h-2v2h-2v1h-1v1h-1v1h-1v1h-1v2h-2v1h-1v1h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-3v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v1h-1v1h-2v2h-1v1h-1v1h-2v1h-1v1h-1v1h-1v1h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-1v1h-1v1h-1v2h-4v2h-2v1h-1v1h-2v2h-2v2h-3v2h-2v2h-3v2h-2v2h-2v1h-1v1h-2v2h-2v1h-1v1h-2v2h-2v2h-2v2h-5v-2h-3v-2h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-1v-1h-1v-1h-2v-2h-1v-1h-1v-1h-2v-1h2v-41h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h2v-1h1v-1h1v-1h1v-1h2v-1h2v-1h1v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-2h2v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-2h2v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2v-2h2v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h2v-2h2v-1h1Z"/><path fill="#c70304" d="M132 263h1v2h1v1h1v1h1v2h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v2h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v2h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h2v2h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v42h-3v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-1h-1v-2h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-1v-2h-4v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-3v-2h-1v-2h-4v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2v-2h-2Z"/><path fill="#fcfcfc" d="M64 64h1v1h2v1h2v1h2v1h1v1h3v1h1v1h2v1h2v1h2v1h2v1h2v1h2v1h2v1h1v1h2v1h2v1h2v1h2v1h2v1h2v1h2v1h2v1h2v1h2v1h2v1h2v1h1v1h2v1h2v1h2v1h2v1h2v1h2v22h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-1v1h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-1v1h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-1v1h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-2v1h-1v1h-2v1h-2v-24h1v-1h2v-1h2v-1h2v-1h2v-1h2v-1h2v-1h2v-1h2v-1h2v-1h2v-1h3v-1h1v-1h3v-1h2v-1h2v-1h2v-1h2v-1h2v-1h2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2v-1h-2Z"/><path fill="#548a08" d="M282 406h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h2v1h1v1h1v2h1v41h-5v-2h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-2v-2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-2h-2v-2h-1v-1h-1v-1h-2v-2h-1v-1h-1v-1h-2v-1h2Z"/><path fill="#0259e5" d="M449 182h1v42h-1v2h-1v2h-2v2h-3v2h-3v2h-2v2h-2v2h-3v2h-3v2h-2v2h-3v2h-1v2h-3v1h-1v-1h-1v-1h-2v-1h-1v-2h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-1h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1h-1v-2h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h1v-1h1v-1h2v-1h1v-1h1v-1h2v-1h1Z"/><path fill="#fff" d="M144 144h32v16h-32Z"/>',
      },
      zoc: {
        width: 256,
        height: 256,
        body: '<defs><linearGradient id="zoc-b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ececec"/><stop offset="1" stop-color="#a9abad"/></linearGradient><linearGradient id="zoc-s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34507f"/><stop offset=".3" stop-color="#1e2f4d"/><stop offset="1" stop-color="#16223a"/></linearGradient></defs><rect x="5" y="22" width="246" height="224" rx="16" fill="url(#zoc-b)" stroke="#8a8c8e" stroke-width="3"/><rect x="21" y="37" width="214" height="174" rx="4" fill="url(#zoc-s)" stroke="#5d6066" stroke-width="2"/><path fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" d="M70 74.5q-3.5-5.5-12-5.5q-12 0-12 10t12 10.5t12 10.5t-12 10.5q-9 0-13-6M58 63v52M80 112h22"/><circle cx="213" cy="229" r="4" fill="#2c8a2c"/><circle cx="225" cy="229" r="4" fill="#61e948"/>',
      },
      // PuTTY's own icon, generated by icons/mksvg.py in the PuTTY source (MIT).
      putty: {
        width: 48,
        height: 48,
        body: '<polygon points="19.985,22.9 44.75,22.9 47.75,19.9 47.75,14.5 22.985,14.5 19.985,17.5" fill="#bfbfbf"/><polygon points="21.485,22.9 21.485,21.4 43.25,21.4 43.25,19 47.75,14.5 47.75,19.9 44.75,22.9" fill="#808080"/><polygon points="19.985,21.4 21.485,21.4 21.485,19 43.25,19 47.75,14.5 46.25,14.5 43.25,17.5 19.985,17.5" fill="#fff"/><rect x="34.235" y="20.35" width="7.5" height="1.05" fill="#000"/><polygon points="19.985,22.9 44.75,22.9 47.75,19.9 47.75,14.5 22.985,14.5 19.985,17.5" fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round" stroke-width="0.5"/><polygon points="23.885,16.9 41.135,16.9 43.535,14.5 43.535,0.25 26.285,0.25 23.885,2.65" fill="#bfbfbf"/><polygon points="23.885,16.9 24.635,16.15 40.385,16.15 40.385,3.4 43.535,0.25 43.535,14.5 41.135,16.9" fill="#808080"/><polygon points="23.885,16.9 24.635,16.15 24.635,3.4 40.385,3.4 41.135,2.65 23.885,2.65" fill="#fff"/><polygon points="24.635,14.65 25.385,13.9 25.385,4.15 39.635,4.15 40.385,3.4 24.635,3.4" fill="#808080"/><polygon points="24.635,14.65 25.385,13.9 39.635,13.9 39.635,4.15 40.385,3.4 40.385,14.65" fill="#fff"/><rect x="25.385" y="4.15" width="14.25" height="9.75" fill="#00f"/><polygon points="25.385,13.9 26.135,13.9 26.135,4.9 39.635,4.9 39.635,4.15 25.385,4.15" fill="#000080"/><polygon points="23.885,16.9 41.135,16.9 43.535,14.5 43.535,0.25 26.285,0.25 23.885,2.65" fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round" stroke-width="0.5"/><polygon points="0.25,47.75 25.015,47.75 28.015,44.75 28.015,39.35 3.25,39.35 0.25,42.35" fill="#bfbfbf"/><polygon points="1.75,47.75 1.75,46.25 23.515,46.25 23.515,43.85 28.015,39.35 28.015,44.75 25.015,47.75" fill="#808080"/><polygon points="0.25,46.25 1.75,46.25 1.75,43.85 23.515,43.85 28.015,39.35 26.515,39.35 23.515,42.35 0.25,42.35" fill="#fff"/><rect x="14.5" y="45.2" width="7.5" height="1.05" fill="#000"/><polygon points="0.25,47.75 25.015,47.75 28.015,44.75 28.015,39.35 3.25,39.35 0.25,42.35" fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round" stroke-width="0.5"/><polygon points="4.15,41.75 21.4,41.75 23.8,39.35 23.8,25.1 6.55,25.1 4.15,27.5" fill="#bfbfbf"/><polygon points="4.15,41.75 4.9,41 20.65,41 20.65,28.25 23.8,25.1 23.8,39.35 21.4,41.75" fill="#808080"/><polygon points="4.15,41.75 4.9,41 4.9,28.25 20.65,28.25 21.4,27.5 4.15,27.5" fill="#fff"/><polygon points="4.9,39.5 5.65,38.75 5.65,29 19.9,29 20.65,28.25 4.9,28.25" fill="#808080"/><polygon points="4.9,39.5 5.65,38.75 19.9,38.75 19.9,29 20.65,28.25 20.65,39.5" fill="#fff"/><rect x="5.65" y="29" width="14.25" height="9.75" fill="#00f"/><polygon points="5.65,38.75 6.4,38.75 6.4,29.75 19.9,29.75 19.9,29 5.65,29" fill="#000080"/><polygon points="4.15,41.75 21.4,41.75 23.8,39.35 23.8,25.1 6.55,25.1 4.15,27.5" fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round" stroke-width="0.5"/><polygon points="23.7001,23.325 13.15,34.25 30.3459,20.325 22.3349,20.325 32.885,9.4 15.6891,23.325" stroke="#000" stroke-linecap="round" stroke-linejoin="round" stroke-width="1"/><polygon points="23.7001,23.325 13.15,34.25 30.3459,20.325 22.3349,20.325 32.885,9.4 15.6891,23.325" fill="#ff0"/>',
      },
      securecrt: {
        width: 256,
        height: 256,
        body: '<defs><linearGradient id="scrt-f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3f3f3"/><stop offset="1" stop-color="#c6c6c6"/></linearGradient><linearGradient id="scrt-t" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#acd7ff"/><stop offset="1" stop-color="#4f84e6"/></linearGradient><linearGradient id="scrt-l" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbfbfb"/><stop offset=".55" stop-color="#d9d9d9"/><stop offset="1" stop-color="#9a9a9a"/></linearGradient></defs><rect x="8" y="8" width="220" height="194" rx="4" fill="url(#scrt-f)" stroke="#8a8a8a" stroke-width="3"/><path d="M25 25h183v28H53v124H25z" fill="url(#scrt-t)" stroke="#7d7d7d" stroke-width="2"/><rect x="53" y="53" width="155" height="124" fill="#fff"/><path d="M53 177V53h155" fill="none" stroke="#3f3f3f" stroke-width="4"/><rect x="64" y="80" width="7" height="12" fill="#7a7a7a"/><rect x="80" y="102" width="170" height="142" rx="3" fill="#dcdcdc" stroke="#555" stroke-width="3"/><rect x="93" y="114" width="145" height="119" fill="#303030" stroke="#9c9c9c" stroke-width="2"/><rect x="113" y="127" width="9" height="15" fill="#f5e400" stroke="#8c7f00" stroke-width="1.5"/><path d="M93.4 144.7A42 42 0 1 0 15.6 173.0" fill="none" stroke="#505050" stroke-width="24"/><path d="M93.4 144.7A42 42 0 1 0 15.6 173.0" fill="none" stroke="url(#scrt-l)" stroke-width="17"/><path d="M89.0 173.8L119.8 174.3A58 58 0 1 1 89.6 143.0Z" fill="url(#scrt-l)" stroke="#505050" stroke-width="3" stroke-linejoin="round"/><circle cx="69" cy="201" r="33" fill="#e7e7e7" stroke="#a5a5a5" stroke-width="3"/><circle cx="67" cy="193" r="11" fill="#111"/><path d="M61 197l17 29 8-5-15-28z" fill="#111"/>',
      },
      // Simple Icons' FileZilla mark (CC0) in FileZilla's red, its letters filled white.
      filezilla: {
        body: '<path fill="#fff" d="M2 2h20v20H2z"/><path fill="#bf0000" d="M23.999 1.861V.803a.81.81 0 0 1-.568-.236.81.81 0 0 1-.234-.567h-1.06a.806.806 0 0 1-1.608 0h-1.06a.805.805 0 0 1-1.608 0h-1.059a.807.807 0 0 1-.845.765.808.808 0 0 1-.764-.765h-1.06a.806.806 0 0 1-1.609 0h-1.058a.805.805 0 0 1-1.608 0h-1.06a.794.794 0 0 1-.825.774A.803.803 0 0 1 7.197 0h-1.06A.806.806 0 0 1 4.53 0H3.47a.803.803 0 0 1-1.607 0H.803a.806.806 0 0 1-.802.803V1.86a.804.804 0 0 1 0 1.607v1.06a.803.803 0 0 1 0 1.607v1.059a.805.805 0 0 1 0 1.608v1.06a.803.803 0 1 1 0 1.607v1.06a.803.803 0 0 1 0 1.606v1.06a.803.803 0 1 1 0 1.608v1.06c.444.017.79.388.774.83a.801.801 0 0 1-.774.775v1.061a.803.803 0 1 1 0 1.608v1.06A.805.805 0 0 1 .804 24h1.06a.806.806 0 0 1 1.607 0h1.06a.806.806 0 0 1 1.608 0h1.059a.806.806 0 0 1 1.609 0h1.06a.804.804 0 0 1 1.607 0h1.06a.806.806 0 0 1 1.607 0H15.2a.807.807 0 0 1 1.61 0h1.058a.807.807 0 0 1 1.61 0h1.059a.804.804 0 0 1 1.606 0h1.054c0-.21.086-.418.235-.568a.808.808 0 0 1 .567-.234v-1.06a.805.805 0 0 1 0-1.606v-1.06a.805.805 0 0 1 0-1.608v-1.06a.806.806 0 0 1 0-1.608v-1.061a.804.804 0 0 1 0-1.608V11.47a.806.806 0 0 1 0-1.608v-1.06a.804.804 0 0 1 0-1.607v-1.06a.805.805 0 0 1 0-1.606v-1.06a.806.806 0 0 1 0-1.608zm-4.067 9.836L13.53 17.92c.58.09 1.14.225 1.742.225 1.464 0 3.147-.445 4.285-.916l-.584 2.745c-1.675.805-2.7.87-3.701.87-1.095 0-2.144-.356-3.215-.356-.602 0-1.473.045-2.008.4l-1.16-2.052 6.604-6.54h-7.6l-1.45 6.806h-3.17L6.577 3.528h10.487l-.67 3.145H9.097l-.624 2.924h11.973z"/>',
      },
      // Remmina's app icon (data/desktop/scalable/apps/org.remmina.Remmina.svg, GPL-2.0-or-later), without its shadows.
      remmina: {
        left: 2.84,
        top: 1.78,
        width: 59.28,
        height: 59.28,
        body: '<g transform="translate(-130.05163 -144.32544)"><circle cx="162.52977" cy="175.74524" r="29.633333" fill="#f6f4ef"/><g transform="matrix(0.66107098 0 0 0.66107098 137.13009 150.39924)"><polygon fill="#20aa73" points="20.618,17.742 20.618,26.923 29.549,32.877 20.618,38.831 20.618,48.012 43.32,32.877"/><polygon fill="#4a93dd" points="55.388,59.232 55.388,50.051 46.457,44.097 55.388,38.143 55.388,28.962 32.685,44.097"/><path fill="#20aa73" d="m64.776 23.074c2.632 4.509 4.147 9.75 4.147 15.348 0 16.845-13.656 30.5-30.5 30.5-9.922 0-18.734-4.741-24.304-12.077L7.53 61.238c7.005 9.461 18.243 15.607 30.892 15.607 21.186 0 38.423-17.236 38.423-38.423 0-7.215-2.002-13.97-5.476-19.744z"/><path fill="#4a93dd" d="m7.922 38.423c0-16.845 13.656-30.5 30.5-30.5 9.826 0 18.561 4.652 24.139 11.868l6.596-4.397C62.142 6.053 50.976 0 38.423 0 17.236 0 0 17.236 0 38.423c0 7.12 1.954 13.789 5.343 19.513l6.594-4.396C9.387 49.083 7.922 43.925 7.922 38.423z"/></g></g>',
      },
      rdp: {
        body: '<rect width="21" height="21" x="1.5" y="1.5" fill="#0078d4" rx="4.5"/><path fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m7.5 18.5l4.6-4.4l-4.6-4.4m9-4.2l-4.6 4.4l4.6 4.4"/>',
      },
      windows: {
        body: '<path fill="currentColor" d="M3 3h8.5v8.5H3zm9.5 0H21v8.5h-8.5zM3 12.5h8.5V21H3zm9.5 0H21V21h-8.5z"/>',
      },
      ubuntu: {
        body: '<path fill="currentColor" stroke-width="0.7" stroke="currentColor" d="m8.668 19.273l1.006-1.742a6 6 0 0 0 8.282-4.781h2.012A8 8 0 0 1 18.929 16a8 8 0 0 1-1.452 1.835a2.5 2.5 0 0 0-1.976.227a2.5 2.5 0 0 0-1.184 1.595a7.98 7.98 0 0 1-5.65-.384m-1.3-.75a7.98 7.98 0 0 1-3.157-4.7C4.696 13.367 5 12.719 5 12c0-.72-.304-1.369-.791-1.825A8 8 0 0 1 5.073 8a8 8 0 0 1 2.295-2.524l1.006 1.742a6 6 0 0 0 0 9.563zm1.3-13.796a8 8 0 0 1 5.648-.387a2.497 2.497 0 0 0 3.161 1.825a8 8 0 0 1 2.49 5.085h-2.013A5.99 5.99 0 0 0 15 6.804a5.99 5.99 0 0 0-5.327-.335zM16 5.072a1.5 1.5 0 1 1 1.5-2.598A1.5 1.5 0 0 1 16 5.072M4.001 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0m12 6.928a1.5 1.5 0 1 1 1.5 2.598a1.5 1.5 0 0 1-1.5-2.598"/>',
      },
      // Material Design Icons (Apache-2.0), inlined so the bundled plugins never
      // resolve an icon over the network.
      docker: {
        body: '<path fill="currentColor" d="M21.81 10.25c-.06-.04-.56-.43-1.64-.43c-.28 0-.56.03-.84.08c-.21-1.4-1.38-2.11-1.43-2.14l-.29-.17l-.18.27c-.24.36-.43.77-.51 1.19c-.2.8-.08 1.56.33 2.21c-.49.28-1.29.35-1.46.35H2.62c-.34 0-.62.28-.62.63c0 1.15.18 2.3.58 3.38c.45 1.19 1.13 2.07 2 2.61c.98.6 2.59.94 4.42.94c.79 0 1.61-.07 2.42-.22c1.12-.2 2.2-.59 3.19-1.16A8.3 8.3 0 0 0 16.78 16c1.05-1.17 1.67-2.5 2.12-3.65h.19c1.14 0 1.85-.46 2.24-.85c.26-.24.45-.53.59-.87l.08-.24zm-17.96.99h1.76c.08 0 .16-.07.16-.16V9.5c0-.08-.07-.16-.16-.16H3.85c-.09 0-.16.07-.16.16v1.58c.01.09.07.16.16.16m2.43 0h1.76c.08 0 .16-.07.16-.16V9.5c0-.08-.07-.16-.16-.16H6.28c-.09 0-.16.07-.16.16v1.58c.01.09.07.16.16.16m2.47 0h1.75c.1 0 .17-.07.17-.16V9.5c0-.08-.06-.16-.17-.16H8.75c-.08 0-.15.07-.15.16v1.58c0 .09.06.16.15.16m2.44 0h1.77c.08 0 .15-.07.15-.16V9.5c0-.08-.06-.16-.15-.16h-1.77c-.08 0-.15.07-.15.16v1.58c0 .09.07.16.15.16M6.28 9h1.76c.08 0 .16-.09.16-.18V7.25c0-.09-.07-.16-.16-.16H6.28c-.09 0-.16.06-.16.16v1.57c.01.09.07.18.16.18m2.47 0h1.75c.1 0 .17-.09.17-.18V7.25c0-.09-.06-.16-.17-.16H8.75c-.08 0-.15.06-.15.16v1.57c0 .09.06.18.15.18m2.44 0h1.77c.08 0 .15-.09.15-.18V7.25c0-.09-.07-.16-.15-.16h-1.77c-.08 0-.15.06-.15.16v1.57c0 .09.07.18.15.18m0-2.28h1.77c.08 0 .15-.07.15-.16V5c0-.1-.07-.17-.15-.17h-1.77c-.08 0-.15.06-.15.17v1.56c0 .08.07.16.15.16m2.46 4.52h1.76c.09 0 .16-.07.16-.16V9.5c0-.08-.07-.16-.16-.16h-1.76c-.08 0-.15.07-.15.16v1.58c0 .09.07.16.15.16"/>',
      },
      github: {
        body: '<path fill="currentColor" d="M12 2A10 10 0 0 0 2 12c0 4.42 2.87 8.17 6.84 9.5c.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34c-.46-1.16-1.11-1.47-1.11-1.47c-.91-.62.07-.6.07-.6c1 .07 1.53 1.03 1.53 1.03c.87 1.52 2.34 1.07 2.91.83c.09-.65.35-1.09.63-1.34c-2.22-.25-4.55-1.11-4.55-4.92c0-1.11.38-2 1.03-2.71c-.1-.25-.45-1.29.1-2.64c0 0 .84-.27 2.75 1.02c.79-.22 1.65-.33 2.5-.33s1.71.11 2.5.33c1.91-1.29 2.75-1.02 2.75-1.02c.55 1.35.2 2.39.1 2.64c.65.71 1.03 1.6 1.03 2.71c0 3.82-2.34 4.66-4.57 4.91c.36.31.69.92.69 1.85V21c0 .27.16.59.67.5C19.14 20.16 22 16.42 22 12A10 10 0 0 0 12 2"/>',
      },
    },
    width: 24,
    height: 24,
  });
}

export const DISTRO_OPTIONS = [
  { id: "ubuntu", label: "Ubuntu" },
  { id: "debian", label: "Debian" },
  { id: "fedora", label: "Fedora" },
  { id: "centos", label: "CentOS" },
  { id: "rhel", label: "Red Hat" },
  { id: "arch", label: "Arch" },
  { id: "opensuse", label: "openSUSE" },
  { id: "kali", label: "Kali" },
  { id: "mint", label: "Linux Mint" },
  { id: "nixos", label: "NixOS" },
  { id: "gentoo", label: "Gentoo" },
  { id: "raspbian", label: "Raspberry Pi" },
  { id: "linux", label: "Linux" },
  { id: "proxmox", label: "Proxmox VE" },
  { id: "pbs", label: "Proxmox BS" },
  { id: "windows", label: "Windows" },
  { id: "routeros", label: "MikroTik RouterOS" },
] as const;

export type DistroId = typeof DISTRO_OPTIONS[number]["id"];

// Icon option list + filter live in a pure module (no virtual:lucide-subset import) so the
// node test runner and option-only consumers can import them; re-exported here for the
// existing `@/utils/icons` import surface.
export { CONNECTION_ICON_OPTIONS, connectionIconKey, filterIconOptions, type ConnectionIconId } from "./iconOptions";
import { CONNECTION_ICON_OPTIONS, HOST_TYPE_ICON_OPTIONS, type ConnectionIconId } from "./iconOptions";
import { DESKTOP_ICON } from "@/lib/conceptIcons";

const ALL_ICON_OPTIONS = [...CONNECTION_ICON_OPTIONS, ...HOST_TYPE_ICON_OPTIONS];

const DISTRO_ALIASES: Record<string, DistroId> = {
  ubuntu: "ubuntu",
  debian: "debian",
  fedora: "fedora",
  centos: "centos",
  rhel: "rhel",
  redhat: "rhel",
  redhatenterprise: "rhel",
  arch: "arch",
  archlinux: "arch",
  opensuse: "opensuse",
  "opensuse-leap": "opensuse",
  "opensuse-tumbleweed": "opensuse",
  sles: "opensuse",
  kali: "kali",
  mint: "mint",
  linuxmint: "mint",
  nixos: "nixos",
  gentoo: "gentoo",
  raspbian: "raspbian",
  raspberrypi: "raspbian",
  linux: "linux",
  proxmox: "proxmox",
  pve: "proxmox",
  pbs: "pbs",
  windows: "windows",
  routeros: "routeros",
  mikrotik: "routeros",
};

export function normalizeDistro(id: string): DistroId {
  return DISTRO_ALIASES[id.trim().toLowerCase()] ?? "linux";
}

export function getDistroLabel(distro: string): string {
  return DISTRO_OPTIONS.find((option) => option.id === normalizeDistro(distro))?.label ?? "Linux";
}

function normalizeConnectionIcon(icon: string): ConnectionIconId | DistroId {
  const normalized = icon.trim().toLowerCase();
  const distro = DISTRO_ALIASES[normalized];
  if (distro) return distro;
  return ALL_ICON_OPTIONS.find((option) => option.id === normalized)?.id ?? "linux";
}

export function getConnectionIconLabel(icon: string): string {
  const normalized = normalizeConnectionIcon(icon);
  return ALL_ICON_OPTIONS.find((option) => option.id === normalized)?.label ?? getDistroLabel(normalized);
}

export function getDistroIcon(distro: string): string {
  const map: Record<string, string> = {
    ubuntu:  "custom:ubuntu",
    debian:  "devicon-plain:debian",
    fedora:  "devicon-plain:fedora",
    centos:  "devicon-plain:centos",
    arch:    "devicon-plain:archlinux",
    rhel:    "devicon-plain:redhat",
    opensuse:"devicon-plain:opensuse",
    kali:    "simple-icons:kalilinux",
    mint:    "devicon-plain:linuxmint",
    nixos:   "devicon-plain:nixos",
    gentoo:  "devicon-plain:gentoo",
    raspbian:"devicon-plain:raspberrypi",
    proxmox: "devicon:proxmox-wordmark",
    pbs:     "devicon:proxmox-wordmark",
    windows: "custom:windows",
    routeros:"simple-icons:mikrotik",
  };
  return map[normalizeDistro(distro)] ?? "devicon-plain:linux";
}

export function getConnectionIcon(icon: string): string {
  const normalized = normalizeConnectionIcon(icon);
  const map: Record<string, string> = {
    docker: "devicon-plain:docker",
    nginx: "simple-icons:nginx",
    apache: "devicon-plain:apache",
    postgresql: "devicon-plain:postgresql",
    mysql: "devicon-plain:mysql",
    mariadb: "simple-icons:mariadb",
    mssql: "devicon-plain:microsoftsqlserver",
    sqlite: "devicon-plain:sqlite",
    mongodb: "devicon-plain:mongodb",
    redis: "devicon-plain:redis",
    nodejs: "devicon-plain:nodejs",
    python: "devicon-plain:python",
    git: "devicon-plain:git",
    kubernetes: "devicon-plain:kubernetes",
    prometheus: "simple-icons:prometheus",
    grafana: "devicon-plain:grafana",
    vnc: DESKTOP_ICON,
    rdp: DESKTOP_ICON,
    telnet: "lucide:cable",
    local: "lucide:terminal",
  };
  return map[normalized] ?? getDistroIcon(normalized);
}

export function getDistroColor(distro: string): string {
  const map: Record<string, string> = {
    ubuntu:  "#E95420",
    debian:  "#A80030",  // alt: "#CE0056"
    fedora:  "#3C6EB4",
    centos:  "#932279",
    arch:    "#1793D1",
    rhel:    "#EE0000",
    opensuse:"#73BA25",
    kali:    "#268BEE",
    mint:    "#87CF3E",
    nixos:   "#5277C3",
    gentoo:  "#54487A",
    raspbian:"#C51A4A",
    proxmox: "#F2F2F2",
    pbs:     "#F2F2F2",
    windows: "#0078D4",
    routeros:"#293239",
  };
  return map[normalizeDistro(distro)] ?? "#4A5568";
}

export function getConnectionIconColor(icon: string): string {
  const normalized = normalizeConnectionIcon(icon);
  const map: Record<string, string> = {
    docker: "#2496ED",
    nginx: "#009639",
    apache: "#D22128",
    postgresql: "#336791",
    mysql: "#4479A1",
    mariadb: "#003545",
    mssql: "#CC2927",
    sqlite: "#0F80CC",
    mongodb: "#47A248",
    redis: "#DC382D",
    nodejs: "#5FA04E",
    python: "#3776AB",
    git: "#F05032",
    kubernetes: "#326CE5",
    prometheus: "#E6522C",
    grafana: "#F46800",
    vnc: "var(--t-bg-card-avatar)",
    rdp: "var(--t-bg-card-avatar)",
    telnet: "var(--t-bg-card-avatar)",
    local: "var(--t-bg-card-avatar)",
  };
  return map[normalized] ?? getDistroColor(normalized);
}

/**
 * Glossy macOS app-icon tile derived from a base brand color: light top → tint
 * → dark bottom, with the shared ring + highlight and a soft colored glow.
 * color-mix is inlined (WebKitGTK-safe), never stored in a custom prop. Shared
 * by ConnectionAvatar and the ConnectionForm distro picker so every distro tile
 * reads as one system.
 */
export function glossyTileStyle(base: string): CSSProperties {
  return {
    background: `linear-gradient(145deg, color-mix(in srgb, ${base} 78%, #ffffff 22%) 0%, ${base} 55%, color-mix(in srgb, ${base} 84%, #000000 16%) 100%)`,
    boxShadow: `var(--t-ring), 0 4px 10px -5px color-mix(in srgb, ${base} 60%, transparent), var(--t-highlight)`,
  };
}

/**
 * Neutral glossy tile for vault objects without a brand color (keys, identities,
 * snippets, folders, known hosts, port-forwarding rules). Same tile role as the
 * distro avatar, filled with the card-avatar surface color so abstract objects
 * read as part of the same system.
 */
export function neutralTileStyle(): CSSProperties {
  return glossyTileStyle("var(--t-bg-card-avatar)");
}

export function chevronRotateStyle(open: boolean, degrees = 180): CSSProperties {
  return { transition: "transform 150ms", transform: open ? `rotate(${degrees}deg)` : "rotate(0deg)" };
}

export function deviceIcon(platform: string): string {
  if (platform === "android" || platform === "ios") return "lucide:smartphone";
  if (platform === "macos") return "lucide:laptop";
  return "lucide:monitor";
}

export const DEVICE_TILE_BASE = "color-mix(in srgb, var(--t-accent) 35%, var(--t-bg-card-avatar))";
