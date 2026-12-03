.PHONY: all backend frontend fmt test check

all: backend frontend

backend:
	go build -o irvc .

frontend:
	cd web && npm install && npm run build

fmt:
	goimports -w $$(find . -name '*.go' -not -path './web/node_modules/*')
	cd web && npm run fmt && npm run lint

test:
	go test ./...
	cd web && npm run --if-present test

check:
	@unfmt="$$(gofmt -l .)"; if [ -n "$$unfmt" ]; then printf "unformatted Go files:\n%s\n" "$$unfmt" >&2; exit 1; fi
	go vet ./...
	go test -race ./...
	cd web && npx tsc -p tsconfig.app.json --noEmit && npx tsc -p tsconfig.node.json --noEmit
	cd web && npx oxlint --deny-warnings
	python3 scripts/check_hygiene.py
