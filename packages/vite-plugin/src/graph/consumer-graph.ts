import { normalizePath } from "../utils";

type AddLinkOptions = {
  map: Map<string, Set<string>>;
  key: string;
  value: string;
};

/**
 * Two-way consumer-to-target links.
 */
class Relation {
  private readonly targetsByConsumer = new Map<string, Set<string>>();
  private readonly consumersByTarget = new Map<string, Set<string>>();

  add(consumer: string, target: string): void {
    addLink({
      map: this.targetsByConsumer,
      key: consumer,
      value: target,
    });
    addLink({
      map: this.consumersByTarget,
      key: target,
      value: consumer,
    });
  }

  consumersOf(target: string): Set<string> {
    return new Set(this.consumersByTarget.get(target) ?? []);
  }

  remove(consumer: string): void {
    for (const target of this.targetsByConsumer.get(consumer) ?? []) {
      const consumers = this.consumersByTarget.get(target);

      consumers?.delete(consumer);

      if (consumers?.size === 0) {
        this.consumersByTarget.delete(target);
      }
    }

    this.targetsByConsumer.delete(consumer);
  }
}

const addLink = (options: AddLinkOptions): void => {
  const { map, key, value } = options;

  const values = map.get(key) ?? new Set<string>();

  values.add(value);
  map.set(key, values);
};

/**
 * Vite module ids that consume project types and files. Resolved virtual schema ids are type
 * consumers too, registered when Vite loads them.
 */
export class ConsumerGraph {
  private readonly consumers = new Set<string>();
  private readonly types = new Relation();
  private readonly files = new Relation();

  getConsumerModules(): string[] {
    return [...this.consumers];
  }

  registerConsumer(consumerModule: string): void {
    this.consumers.add(normalizePath(consumerModule));
  }

  registerTypeConsumer(consumerModule: string, typeKey: string): void {
    const consumer = normalizePath(consumerModule);

    this.consumers.add(consumer);
    this.types.add(consumer, typeKey);
  }

  registerFileConsumer(consumerModule: string, sourceFile: string): void {
    const consumer = normalizePath(consumerModule);

    this.consumers.add(consumer);
    this.files.add(consumer, normalizePath(sourceFile));
  }

  getTypeConsumers(typeKey: string): Set<string> {
    return this.types.consumersOf(typeKey);
  }

  getFileConsumers(sourceFile: string): Set<string> {
    return this.files.consumersOf(normalizePath(sourceFile));
  }

  clearConsumer(consumerModule: string): void {
    const consumer = normalizePath(consumerModule);

    this.consumers.delete(consumer);
    this.types.remove(consumer);
    this.files.remove(consumer);
  }
}
