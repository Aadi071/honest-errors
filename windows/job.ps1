# Puts a process and everything it will start into a Windows job, so they can be stopped together.
# Reads "hold <pid>" and "stop <pid>" from standard input. When that ends, all jobs are closed,
# and Windows stops what is still in them.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Job {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] info, int length);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static IntPtr Hold(int pid) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION with only LimitFlags set, to JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000).
    byte[] info = new byte[IntPtr.Size == 8 ? 144 : 112];
    info[17] = 0x20;
    // PROCESS_TERMINATE and PROCESS_SET_QUOTA
    IntPtr process = OpenProcess(0x101, false, pid);
    bool held = SetInformationJobObject(job, 9, info, info.Length) && AssignProcessToJobObject(job, process);
    CloseHandle(process);
    if (held) return job;
    CloseHandle(job);
    return IntPtr.Zero;
  }
  public static bool Stop(IntPtr job) {
    bool stopped = TerminateJobObject(job, 1);
    CloseHandle(job);
    return stopped;
  }
}
'@
$jobs = @{}
[Console]::Out.WriteLine('ready True')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $what, $id = $line -split ' '
  if ($what -eq 'hold') {
    $jobs[$id] = [Job]::Hold([int]$id)
    $done = $jobs[$id] -ne [IntPtr]::Zero
  } else {
    $done = [Job]::Stop($jobs[$id])
    $jobs.Remove($id)
  }
  [Console]::Out.WriteLine("$what $done")
}
