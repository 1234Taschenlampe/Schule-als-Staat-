use std::net::{Ipv4Addr, SocketAddrV4};

#[tokio::main]
async fn main() {
    let port = std::env::var("ROTH_LOCAL_PORT")
        .ok()
        .map_or(Ok(8080), |value| value.parse::<u16>())
        .expect("ROTH_LOCAL_PORT must be a valid port");
    let listener = tokio::net::TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port))
        .await
        .expect("cannot bind the loopback address");
    println!(
        "Roth Vegas, nur synthetische Testdaten: http://{}",
        listener.local_addr().unwrap()
    );
    axum::serve(listener, roth_local::app())
        .await
        .expect("local server failed");
}
