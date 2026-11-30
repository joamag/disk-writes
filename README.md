# joamag/disk-writes

Simple GitHub action to report the disk writes of a job on its runner.

Measures what the job wrote to the disk of its runner, between the step that uses the action and the end of the job, and shows it as a notice of the run (also listed in the checks of a pull request) and as a line of the job summary, compared with a daily budget of writes, to bring awareness to the wear of the SSDs of self-hosted runners.

## Development

The action is written in TypeScript, in `src/`, and bundled with Rollup into `dist/index.js`, the file that the runner runs, which is committed along with the sources.

```bash
npm install
npm run bundle
```

Run `npm test` for the unit tests in `__tests__/` and their coverage, `npm run lint` for ESLint, and `npm run all` to format, lint, test and bundle in one go. The CI checks that `dist/` matches the sources, so bundle before committing.

## Usage

Add it as the first step of the job, the report being written by its post step, at the end of the job, whatever the outcome of the job:

```yaml
- uses: joamag/disk-writes@master
  with:
    budget-gb: 200
```

The notice reads like `This job wrote 3.2 GB to the runner's disk (1.6% of the 200 GB/day budget)`.

The writes come from the `io.stat` of the cgroup v2 of the job (eg: the Docker container of a self-hosted runner), taking the device that wrote the most during the job, as the devices stacked on each other (eg: a `dm` device on `vda`, or an `md` mirror on its disks) each count the same write. Without it (eg: cgroup v1, or a virtual machine such as the runners hosted by GitHub), they come from `/proc/diskstats`, summing what the whole disks of the machine wrote during the job (without their partitions and the devices stacked on them), which then also counts the writes of everything else running on the machine. On the platforms without either (eg: macOS and Windows) the report is skipped with a warning.

The writes still waiting in memory at the end of the job, not yet sent to the disk, which reach it shortly after, are counted too, from the dirty bytes of the `memory.stat` of the cgroup (or of `/proc/meminfo` for the whole machine), without forcing them to the disk: the data that the job deleted before it reached the disk is never written, so it is rightly left out of the count.

The report is only informative, so it never fails the job. It does not count the writes of the containers that the job starts apart from its own (eg: the builders of `docker buildx` or the services of the job), nor the writes of memory mapped files that are not yet flushed.
