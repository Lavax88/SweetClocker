use clap::Parser;
use scctl::cli::{execute_cli, Cli};
use scctl::sysroot::RealSysRoot;

fn main() {
    let cli = Cli::parse();
    let sys = RealSysRoot::new();
    match execute_cli(&sys, cli) {
        Ok(code) => std::process::exit(code),
        Err(err) => {
            eprintln!("{{\"ok\":false,\"error\":{}}}", serde_json::json!(err));
            std::process::exit(1);
        }
    }
}
