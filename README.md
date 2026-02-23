# homebridge-eightsleep-pod

Homebridge plugin for controlling an Eight Sleep Pod as a HomeKit Heater/Cooler accessory.

## Installation

```sh
npm i --save homebridge-eightsleep-pod
```

## Usage

Example Homebridge config:

```json
"platforms": [
  {
    "platform": "EightSleepPod",
    "email": "email@example.com",
    "password": "your-password"
  }
]
```

## Development

Requirements:
- Node.js `>=20.19.0`
- `pnpm` `10.x`

Setup:

```sh
pnpm install
```

`lefthook` installs automatically via the `prepare` script.

Common commands:

```sh
pnpm lint
pnpm format:check
pnpm test
pnpm build
```

## Screenshots

![tiles](https://i.imgur.com/cFjwXci.png)
![controls](https://i.imgur.com/zL8bB8W.png)

## License

MIT
