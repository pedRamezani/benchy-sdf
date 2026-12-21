/**
 * Meshing for the STL and 3MF export, run in mesher.worker.ts: a coarse grid finds the surface, blocks of a finer one near it
 * find where it crosses the grid, dual contouring places one vertex per piece of surface in each cell, and merging
 * takes away triangles that change the surface by less than a tolerance.
 */
export { contour } from './contour';
export { blocks, corners, crossings, dense, FINE, type Grid, type Lattice, type Mesh, sparse } from './grid';
export { merge, trouble, withoutFins } from './merge';
export { bed, measure, type Stats, stl } from './stl';
export { threemf, zip } from './threemf';
