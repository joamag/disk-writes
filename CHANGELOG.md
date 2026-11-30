# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

* Report of the disk writes of a job on its runner, as a notice of the run and a line of the job summary, compared with a daily budget of writes
* Writes measured from the cgroup v2 of the job (eg: the container of a self-hosted runner), falling back to the whole disks of the machine
* Writes still waiting in memory at the end of the job counted too
* Written in TypeScript, with unit tests and a check that the bundled action is up to date

### Changed

*

### Fixed

*
