#!/usr/bin/env python3
"""Cumulative per-process CPU, wakeups, disk writes and (macOS) energy for the PIDs given, as JSON.

macOS reads proc_pid_rusage v6: no root needed for one's own processes. ri_energy_nj is the
kernel's own energy estimate for the process on Apple silicon; it excludes display, radio and
GPU work done on its behalf. Linux reads /proc.
"""
import ctypes, json, os, sys

def mac(pid):
    fields = """user_time system_time pkg_idle_wkups interrupt_wkups pageins wired_size resident_size
    phys_footprint proc_start_abstime proc_exit_abstime child_user_time child_system_time
    child_pkg_idle_wkups child_interrupt_wkups child_pageins child_elapsed_abstime diskio_bytesread
    diskio_byteswritten cpu_time_qos_default cpu_time_qos_maintenance cpu_time_qos_background
    cpu_time_qos_utility cpu_time_qos_legacy cpu_time_qos_user_initiated
    cpu_time_qos_user_interactive billed_system_time serviced_system_time logical_writes
    lifetime_max_phys_footprint instructions cycles billed_energy serviced_energy
    interval_max_phys_footprint runnable_time flags user_ptime system_ptime pinstructions pcycles
    energy_nj penergy_nj secure_time_in_system secure_ptime_in_system neural_footprint
    lifetime_max_neural_footprint interval_max_neural_footprint""".split()
    class Info(ctypes.Structure):
        _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [(f, ctypes.c_uint64) for f in fields] + [("reserved", ctypes.c_uint64 * 9)]
    lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    info = Info()
    if lib.proc_pid_rusage(pid, 6, ctypes.byref(info)) != 0:
        return None
    class Timebase(ctypes.Structure):
        _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]
    base = Timebase()
    ctypes.CDLL(None).mach_timebase_info(ctypes.byref(base))
    return {
        "cpuMs": (info.user_time + info.system_time) * base.numer / base.denom / 1e6,
        "idleWakeups": info.pkg_idle_wkups,
        "interruptWakeups": info.interrupt_wkups,
        "diskWriteBytes": info.diskio_byteswritten,
        "logicalWriteBytes": info.logical_writes,
        "energyMilliJ": info.energy_nj / 1e6,
        "residentMB": info.resident_size / 1e6,
        "footprintMB": info.phys_footprint / 1e6,
    }

def linux(pid):
    try:
        stat = open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()
        switches = 0
        for task in os.listdir(f"/proc/{pid}/task"):
            for line in open(f"/proc/{pid}/task/{task}/status"):
                if "ctxt_switches" in line:
                    switches += int(line.split()[1])
        io = dict(line.strip().split(": ") for line in open(f"/proc/{pid}/io"))
        pages = int(open(f"/proc/{pid}/statm").read().split()[1])
    except OSError:
        return None
    tick = os.sysconf("SC_CLK_TCK")
    return {
        "cpuMs": (int(stat[11]) + int(stat[12])) * 1000 / tick,
        "contextSwitches": switches,
        "diskWriteBytes": int(io["write_bytes"]),
        "logicalWriteBytes": int(io["wchar"]),
        "residentMB": pages * os.sysconf("SC_PAGE_SIZE") / 1e6,
    }

read = mac if sys.platform == "darwin" else linux
print(json.dumps({pid: read(int(pid)) for pid in sys.argv[1:]}))
