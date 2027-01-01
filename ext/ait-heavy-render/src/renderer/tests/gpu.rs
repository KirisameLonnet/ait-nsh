//! One frame drawn off screen on a real adapter, and its pixels read back.

use std::pin::pin;
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use nsh_core::JsonValue;
use nsh_gpu::{GpuContext, GpuFrame, GpuFrameParts, GpuRenderer, wgpu};

use super::super::TerminalRenderer;
use crate::color::ResolvedTerminalPalette;
use crate::emulator::{TerminalEmulator, pure::PureVtEmulator};
use crate::session::TerminalSession;

const WIDTH: u32 = 256;
const HEIGHT: u32 = 64;
const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

/// Native adapter and device futures are ready when made, or soon after.
fn wait<T>(future: impl Future<Output = T>) -> T {
    let mut future = pin!(future);
    let mut context = Context::from_waker(Waker::noop());
    loop {
        if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
            return value;
        }
        std::thread::yield_now();
    }
}

fn pixel(pixels: &[u8], x: u32, y: u32) -> [u8; 4] {
    let at = ((y * WIDTH + x) * 4) as usize;
    [pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3]]
}

fn read_back(device: &wgpu::Device, queue: &wgpu::Queue, texture: &wgpu::Texture) -> Vec<u8> {
    // 256 pixels of 4 bytes meet the row alignment of copies.
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size: u64::from(WIDTH * HEIGHT * 4),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
    encoder.copy_texture_to_buffer(
        texture.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &buffer,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(WIDTH * 4),
                rows_per_image: Some(HEIGHT),
            },
        },
        texture.size(),
    );
    queue.submit([encoder.finish()]);
    buffer.map_async(wgpu::MapMode::Read, .., |mapped| mapped.expect("mapped"));
    device
        .poll(wgpu::PollType::wait_indefinitely())
        .expect("the copy ends");
    let pixels = buffer.get_mapped_range(..).expect("mapped range").to_vec();
    buffer.unmap();
    pixels
}

#[test]
#[ignore = "needs a GPU adapter"]
fn a_frame_drawn_off_screen_shows_the_cells() {
    let instance = wgpu::Instance::default();
    let adapter = wait(instance.request_adapter(&wgpu::RequestAdapterOptions::default()))
        .expect("this machine has no GPU adapter");
    println!("adapter: {:?}", adapter.get_info());
    let (device, queue) =
        wait(adapter.request_device(&wgpu::DeviceDescriptor::default())).expect("a device");

    // A red-backed blank cell, then a letter, then nothing.
    let mut emulator = PureVtEmulator::new(20, 3, 10);
    emulator.feed(b"\x1b[?25l\x1b[48;2;200;0;0m \x1b[0m\x1b[38;2;0;255;0mM");
    let session = TerminalSession::with_emulator(Box::new(emulator), 20.0, 1.2);

    let mut renderer = TerminalRenderer::default();
    renderer.set_prop("sessionId", Some(&JsonValue::from(session.session_id())));
    renderer.prepare(&GpuContext::new(&device, &queue));

    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size: wgpu::Extent3d {
            width: WIDTH,
            height: HEIGHT,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
    let mut events = Vec::new();
    renderer.render(&mut GpuFrame::new(GpuFrameParts::new(
        &device,
        &queue,
        &view,
        FORMAT,
        (WIDTH, HEIGHT),
        1.0,
        Duration::ZERO,
        &mut encoder,
        &mut events,
    )));
    queue.submit([encoder.finish()]);
    let pixels = read_back(&device, &queue, &texture);

    let metrics = events
        .iter()
        .find(|event| event.name.as_ref() == "metrics")
        .expect("cell metrics are told");
    let size = |name: &str| {
        let value = metrics.data[name].as_f64().expect("a size");
        format!("{value:.0}").parse::<u32>().expect("whole pixels")
    };
    let (cell_width, cell_height) = (size("cellWidth"), size("cellHeight"));
    let background = ResolvedTerminalPalette::default().background;

    assert_eq!(
        pixel(&pixels, cell_width / 2, cell_height / 2),
        [200, 0, 0, 255]
    );
    assert_eq!(pixel(&pixels, WIDTH - 1, HEIGHT - 1), background);
    let green = (cell_width + 1..cell_width * 2)
        .flat_map(|x| (0..cell_height).map(move |y| (x, y)))
        .filter(|&(x, y)| {
            let [red, green, _, _] = pixel(&pixels, x, y);
            green > 180 && red < 80
        })
        .count();
    assert!(green > 4, "the glyph leaves {green} green pixels");
}
