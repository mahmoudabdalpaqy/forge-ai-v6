// P0: relative asset URLs so the built artifact also works from file://
// (vite's default absolute "/assets/..." breaks under file:// and any subpath).
export default { base: './' };
