# Spike 23: iPad and Mac groups alongside

**Result: partial.** zwaailicht is iPhone only (`TARGETED_DEVICE_FAMILY: "1"`), so there is no iPad or Mac build of it to capture.
- **Mac:** stopped at signing, as briefed. The app was not changed.
- **iPad:** the iPhone build runs on an iPad simulator, but only as a phone-sized window in the middle of the iPad screen.
- **Cost of a group:** each simulator (iPhone, Duo, iPad) costs about **2 GB of private memory and 3.5 GB of the machine's memory** once settled. It also takes **7 to 11 cores for its first minute**.
- **Cold start:** **12 to 17 s** (median) from cold to the first settled picture.

Run 6 December 2026 on an M4 Max (16 cores, 128 GB), Xcode 27.1, new simulators: iPhone 18 Pro and iPad Pro 11-inch (M5) on iOS 27.0, iPhone Duo on iOS 27.1. The same zwaailicht preview host build as spikes 18 to 22.

## Mac: stopped at signing

- Xcode offers "My Mac (Designed for iPad)" as a destination for the preview host. Plain macOS and Mac Catalyst are refused: the project supports neither.
- **The build fails at signing:**

  > Provisioning profile "iOS Team Provisioning Profile: \*" doesn't include the currently selected device

- Overriding signing on the command line (ad hoc, no team) fails too: "requires a provisioning profile".
- **What it would take:** register this Mac on the team's developer account (`-allowProvisioningUpdates`, or once in Xcode). That changes Jip's Apple account, so it was not done.
- No Mac numbers below.

## iPad: an iPhone app in a window

- The iPhone host build installs and runs on the iPad simulator with no change: it is the same simulator binary.
- iPadOS 27 shows it as **a phone-sized window about 420 points wide on the 834-point screen**, centred on the wallpaper (`img/23-ipad-iphone-app-window.png`).
- So for an iPhone-only app, an iPad group shows the iPhone layout again, in a frame. It adds nothing a size preview cannot already show.
- An iPad group only becomes useful for an app that builds for iPad.

## Measured

### What one group costs

Each group was booted alone, with the host launched at once and showing the nearby list. Samples came every 30 s for 5 minutes. Then the iPhone and iPad were booted together. The brief allows at most two booted at once, so three together was not measured.

| Group | Private memory, settled | Machine memory in use, over none | Host app | CPU, first minute | CPU, settled (2 to 5 min) |
| --- | --- | --- | --- | --- | --- |
| None booted | — | 58.1 GB (baseline) | — | — | — |
| iPhone 18 Pro | 1.8 to 2.1 GB | +3.4 to +4.7 GB | 373 MB | 700 to 820% | bursts of 75 to 120%, between quiet minutes |
| iPad Pro 11 | 1.9 to 2.0 GB | +3.2 to +4.0 GB | 262 MB | 230 to 1130% | **about 1%** |
| iPhone Duo | 1.8 to 1.9 GB | +4.2 to +5.0 GB | 262 MB | 380 to 800% | **10 to 12%**, steady |
| iPhone and iPad together | 4.1 GB | **+7.0 GB** | — | 650 + 610% | about 1% each after 3 minutes |

- **Private memory** is each process's own physical footprint (as `top` shows it), summed over every process under that simulator.
- **Machine memory** is `vm_stat`'s app, wired and compressed memory. It moves by about half a gigabyte with whatever else Jip's Mac is doing, so read it as a range.
- **Resident size is no measure here:** summed over about 250 processes per simulator, it came to 30 GB each, because every process counts the shared system pages again.
- **Back at baseline:** after all simulators shut down, the machine was back to 58.2 GB.
- **Settled CPU:**
  - The iPad goes quiet.
  - The Duo keeps using about a tenth of a core.
  - This iPhone simulator kept doing background work for minutes. It had already been used for an afternoon of spikes, so that may be its own backlog rather than a cost of iPhones.

**Estimate for all three up** (iPhone, Duo, iPad), from the rows above, not measured together: **about 6 GB private, 10 to 13 GB of the machine's memory**. Once settled that is 10 to 30% of one core. Bringing all three up at once would take most of the 16 cores for a minute.

### Time to bring a cold group up

5 runs each:
1. Shut down, wait 3 s.
2. `simctl boot` and `bootstatus -b`.
3. Launch the host on the nearby list.
4. Take screenshots until two in a row, at least 0.3 s apart, are the same.

The host was already installed.

| Group | Boot (median / worst) | Launch returns (median / worst) | **First settled picture (median / worst)** |
| --- | --- | --- | --- |
| iPhone 18 Pro | 1.6 / 1.6 s | 5.1 / 5.4 s | **12.2 / 13.2 s** |
| iPad Pro 11 | 2.2 / 3.4 s | 5.8 / 6.5 s | **13.3 / 16.1 s** |
| iPhone Duo | 2.5 / 2.7 s | 8.1 / 10.2 s | **16.9 / 22.7 s** |

- **Boot is not the slow part.** `bootstatus` returns in about 2 s. Then `simctl launch` waits 5 to 10 s for the system to be ready for apps, and the first picture takes about 6 s more while the device finishes starting.
- **The first boot of a new simulator is slower:** 17 s to `bootstatus` alone, measured once, for the iPad.

## What this changes in the plan

1. **"A group's simulator boots only when asked for" holds**, with numbers:
   - **On demand:** about 12 to 17 s to the first picture, and a minute of heavy CPU.
   - **Kept up:** about 3.5 to 4.5 GB of machine memory per group, and near-idle CPU.
   - On a 128 GB Mac all groups can stay up. On a 16 or 24 GB Mac, one group beside the iPhone is the most to keep up.
   - Make it a setting per Mac, with "boot when the group comes into view" as the default.
2. **Hide the wait:**
   - Start booting when a group's lane is opened, not when its picture is needed.
   - Show the last pictures (from git and R2) while it boots.
   - Once a simulator has run, keep it up for a while rather than shutting it down after one picture.
3. **Groups come from what the app builds for, and an iPhone-only app gets no iPad group.** Running it on an iPad shows the iPhone layout in a frame. The plan already says "from what the Xcode project says it supports"; this confirms skipping the iPad then.
4. **The Mac group needs the Mac on the team's provisioning profile**, even for "Designed for iPad". Avec cannot do this quietly. Say so in the lane: "register this Mac in Xcode to capture the Mac build", and let the owner do it.
5. **Keep measuring memory as private footprint**, not resident size, if the daemon reports what simulators cost.

## Not covered

- An app that really builds for iPad or Mac: there was none to try without changing zwaailicht.
- Three simulators up at once (the brief's limit of two).
- Hot reload and off-screen sizes in the iPad simulator. Spikes 19 and 22 suggest the renderer works once given the iPad's metrics, but that was not tried.
- Smaller Macs: the memory numbers are from a 128 GB machine with no memory pressure. Under pressure, macOS compresses simulators, and the numbers would differ.
