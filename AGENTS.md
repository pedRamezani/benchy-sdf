# BenchySDF

A true signed distance field of 3DBenchy as a Python package (C++ core), plus a Svelte app that previews it and prints the matching Python.

- Python uses **uv**, the app in `web/` uses **npm**.
- `make check` and `make test` for Python, `make web-test` for the app. `make help` lists the rest.
- Units are mm, z is up, distances are negative inside.
- `README.md` is kept short for people; details go in `docs/guide.md`. The docs (Zensical, published to GitHub Pages by `.github/workflows/docs.yml`) use the README as their home page, so its links and images use full GitHub URLs. Screenshots in `docs/assets/` are of the live app at 1280×720, twice the pixels, with `.handles` hidden.

Read the one that matches your task:

- [Python package and C++ core](docs/agents/python.md)
- [Adding or changing an operation](docs/agents/operations.md): it lives in two languages that must agree
- [Web app](docs/agents/web.md)
- [Data files and rebuilding them](docs/agents/data.md)
