// Never open a console window, not even in test builds: the CPU-temperature helper is a
// copy of this exe started by Task Scheduler, and it must stay completely invisible.
// (`tauri dev` still shows the logs: it hands the app its output pipes directly.)
#![windows_subsystem = "windows"]

fn main() {
    substrate_lib::run()
}
